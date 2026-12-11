import type {
  ClassGroup,
  Institution,
  SolveResult,
  SubjectAssignment,
  Teacher,
  TimetableSlot,
} from '../types/timetable';

interface StartMessage {
  type: 'start';
  institution: Institution;
  lockedSlots?: TimetableSlot[];
  strictMode?: boolean;
  flexibleMode?: boolean;
  options?: {
    seed?: number;
    maxMs?: number;
    [key: string]: unknown;
  };
}

interface ControlMessage {
  type: 'stop' | 'cancel';
}

type WorkerIncomingMessage = StartMessage | ControlMessage;

interface DiagnosticFinding {
  category: 'Teacher' | 'Constraint' | 'Reserve / Lock' | 'Class / Subject';
  target: string;
  reason: string;
  fix: string;
}

let cancelled = false;
let stopRequested = false;

function normalizeDay(day: string): string {
  return String(day ?? '').trim();
}

function slotKey(day: string, period: number): string {
  return `${normalizeDay(day)}::${period}`;
}

function getTeacherConcessions(teacher: Teacher, institution: Institution) {
  const anyTeacher = teacher as unknown as Record<string, unknown>;
  const anyInst = institution as unknown as Record<string, unknown>;
  const concessionMap =
    (anyInst.concessions as Record<string, Record<string, unknown>> | undefined) ??
    (anyInst.teacherConcessions as Record<string, Record<string, unknown>> | undefined) ??
    {};
  const tConc = concessionMap[teacher.id] ?? concessionMap[teacher.name] ?? {};

  const maxContinuous =
    Number(
      anyTeacher.maxContinuous ??
        anyTeacher.maxConsecutive ??
        tConc.maxContinuous ??
        tConc.maxConsecutive ??
        0,
    ) || 0;

  const maxPerDay =
    Number(
      anyTeacher.maxPerDay ??
        anyTeacher.maxPeriodsPerDay ??
        tConc.maxPerDay ??
        tConc.maxPeriodsPerDay ??
        0,
    ) || 0;

  const minPerDay =
    Number(
      anyTeacher.minPerDay ??
        anyTeacher.minPeriodsPerDay ??
        tConc.minPerDay ??
        tConc.minPeriodsPerDay ??
        0,
    ) || 0;

  const offDays = new Set<string>(
    [
      ...((Array.isArray(anyTeacher.offDays) ? anyTeacher.offDays : []) as string[]),
      ...((Array.isArray(tConc.offDays) ? tConc.offDays : []) as string[]),
    ].map(normalizeDay),
  );

  const unavailableSlots = new Set<string>(
    [
      ...((Array.isArray(anyTeacher.unavailableSlots) ? anyTeacher.unavailableSlots : []) as string[]),
      ...((Array.isArray(anyTeacher.blockedSlots) ? anyTeacher.blockedSlots : []) as string[]),
      ...((Array.isArray(tConc.unavailableSlots) ? tConc.unavailableSlots : []) as string[]),
      ...((Array.isArray(tConc.blockedSlots) ? tConc.blockedSlots : []) as string[]),
    ].map(String),
  );

  return {
    maxContinuous,
    maxPerDay,
    minPerDay,
    offDays,
    unavailableSlots,
  };
}

function getClassReservedKeys(cls: ClassGroup, institution: Institution): Set<string> {
  const anyCls = cls as unknown as Record<string, unknown>;
  const anyInst = institution as unknown as Record<string, unknown>;
  const reserved = new Set<string>();

  const directReserved = Array.isArray(anyCls.reservedSlots) ? anyCls.reservedSlots : [];
  const blockedCls = Array.isArray(anyCls.blockedSlots) ? anyCls.blockedSlots : [];
  const instBlocked = Array.isArray(anyInst.blockedSlots) ? anyInst.blockedSlots : [];

  for (const item of [...directReserved, ...blockedCls, ...instBlocked]) {
    if (typeof item === 'string') {
      reserved.add(item);
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      if (!obj.classId || obj.classId === cls.id || obj.className === cls.name) {
        if (obj.day !== undefined && obj.period !== undefined) {
          reserved.add(slotKey(String(obj.day), Number(obj.period)));
        }
      }
    }
  }

  return reserved;
}

function getAssignments(institution: Institution): SubjectAssignment[] {
  const anyInst = institution as unknown as Record<string, unknown>;
  if (Array.isArray(institution.assignments) && institution.assignments.length > 0) {
    return institution.assignments;
  }
  if (Array.isArray(anyInst.subjectAssignments)) {
    return anyInst.subjectAssignments as SubjectAssignment[];
  }
  return [];
}

function getAllSlotKeys(institution: Institution): string[] {
  const days = (institution.config?.days ?? []).map(normalizeDay).filter(Boolean);
  const periodsPerDay = Number(institution.config?.periodsPerDay ?? 0);
  const keys: string[] = [];
  for (const d of days) {
    for (let p = 1; p <= periodsPerDay; p++) {
      keys.push(slotKey(d, p));
    }
  }
  return keys;
}

function runDiagnostics(
  institution: Institution,
  lockedSlots: TimetableSlot[],
  strictMode: boolean,
): DiagnosticFinding[] {
  const findings: DiagnosticFinding[] = [];
  const days = (institution.config?.days ?? []).map(normalizeDay).filter(Boolean);
  const periodsPerDay = Number(institution.config?.periodsPerDay ?? 0);
  const totalDays = days.length;
  const teachers = institution.teachers ?? [];
  const classes = institution.classes ?? [];
  const assignments = getAssignments(institution);

  const teacherMap = new Map<string, Teacher>();
  for (const t of teachers) {
    teacherMap.set(t.id, t);
    if (t.name) teacherMap.set(t.name, t);
  }

  const classMap = new Map<string, ClassGroup>();
  for (const c of classes) {
    classMap.set(c.id, c);
    if (c.name) classMap.set(c.name, c);
  }

  // 1. Check Locked / Reserved Slots conflicts
  const lockedByClass = new Map<string, TimetableSlot[]>();
  const lockedByTeacher = new Map<string, TimetableSlot[]>();

  for (const ls of lockedSlots) {
    const anyLs = ls as unknown as Record<string, unknown>;
    const cKey = String(anyLs.classId ?? anyLs.className ?? '');
    const tKey = String(anyLs.teacherId ?? anyLs.teacherName ?? '');
    if (cKey) {
      lockedByClass.set(cKey, [...(lockedByClass.get(cKey) ?? []), ls]);
    }
    if (tKey) {
      lockedByTeacher.set(tKey, [...(lockedByTeacher.get(tKey) ?? []), ls]);
    }
  }

  for (const cls of classes) {
    const clsAssignments = assignments.filter(
      (a) => a.classId === cls.id || (a as unknown as Record<string, unknown>).className === cls.name,
    );
    const neededPeriods = clsAssignments.reduce(
      (sum, a) => sum + Number(a.periodsPerWeek ?? (a as unknown as Record<string, unknown>).periods ?? 0),
      0,
    );
    const reservedKeys = getClassReservedKeys(cls, institution);
    const clsLocked = lockedByClass.get(cls.id) ?? lockedByClass.get(cls.name) ?? [];
    const totalClassSlots = totalDays * periodsPerDay;
    const usableClassSlots = Math.max(0, totalClassSlots - reservedKeys.size);

    if (neededPeriods > usableClassSlots) {
      findings.push({
        category: 'Reserve / Lock',
        target: `Class ${cls.name}`,
        reason: `Class ${cls.name}-ന് ആകെ ${neededPeriods} പീരിയഡുകൾ വേണം; എന്നാൽ Reserved/Blocked സ്ലോട്ടുകൾ (${reservedKeys.size}) കഴിച്ച് ബാക്കിയുള്ളത് ${usableClassSlots} സ്ലോട്ടുകൾ മാത്രമാണ്.`,
        fix: `Class ${cls.name}-ന്റെ Reserved/Blocked സ്ലോട്ടുകൾ കുറയ്ക്കുക അല്ലെങ്കിൽ ആകെ പീരിയഡുകളുടെ എണ്ണം ${usableClassSlots}-ൽ താഴെയാക്കുക.`,
      });
    }

    for (const ls of clsLocked) {
      const anyLs = ls as unknown as Record<string, unknown>;
      const d = normalizeDay(String(anyLs.day ?? ''));
      const p = Number(anyLs.period ?? 0);
      if (d && p > 0 && reservedKeys.has(slotKey(d, p))) {
        findings.push({
          category: 'Reserve / Lock',
          target: `Class ${cls.name} (${d}, P${p})`,
          reason: `Locked slot (${d}, Period ${p}) ഒരു Reserved/Blocked സ്ലോട്ടിലാണ് വരുന്നത്.`,
          fix: `${d} Period ${p}-ലെ Reserve/Block മാറ്റുക അല്ലെങ്കിൽ Locked slot മാറ്റി നിശ്ചയിക്കുക.`,
        });
      }
    }
  }

  // 2. Check Teacher load, Max/Day, Min/Day, Max Continuous, and Unavailable/Reserved slots
  for (const teacher of teachers) {
    const tAssignments = assignments.filter((a) => {
      const anyA = a as unknown as Record<string, unknown>;
      return (
        a.teacherId === teacher.id ||
        anyA.teacherName === teacher.name ||
        (Array.isArray(anyA.teacherIds) && anyA.teacherIds.includes(teacher.id))
      );
    });

    const assignedPeriods = tAssignments.reduce(
      (sum, a) => sum + Number(a.periodsPerWeek ?? (a as unknown as Record<string, unknown>).periods ?? 0),
      0,
    );

    const conc = getTeacherConcessions(teacher, institution);
    const activeDays = days.filter((d) => !conc.offDays.has(d));

    // Count available slots across active days
    let availableSlotCount = 0;
    for (const d of activeDays) {
      for (let p = 1; p <= periodsPerDay; p++) {
        const k = slotKey(d, p);
        if (!conc.unavailableSlots.has(k) && !conc.unavailableSlots.has(String(p))) {
          availableSlotCount++;
        }
      }
    }

    const maxCapBySlots = availableSlotCount;
    const maxCapByDailyLimit =
      conc.maxPerDay > 0 ? conc.maxPerDay * activeDays.length : Infinity;
    const effectiveMaxCapacity = Math.min(maxCapBySlots, maxCapByDailyLimit);

    if (assignedPeriods > effectiveMaxCapacity) {
      const reasons: string[] = [];
      if (conc.maxPerDay > 0 && conc.maxPerDay * activeDays.length < assignedPeriods) {
        reasons.push(
          `Max / Day = ${conc.maxPerDay} × Active Days (${activeDays.length}) = പരമാവധി ${conc.maxPerDay * activeDays.length} പീരിയഡ് മാത്രമേ സാധ്യമാകൂ`,
        );
      }
      if (conc.offDays.size > 0 || conc.unavailableSlots.size > 0) {
        reasons.push(
          `Off Days (${Array.from(conc.offDays).join(', ') || 'none'}) / Blocked slots കാരണം ലഭ്യമായ സ്ലോട്ടുകൾ ${maxCapBySlots} മാത്രമാണ്`,
        );
      }
      findings.push({
        category: 'Teacher',
        target: `${teacher.name}`,
        reason: `${teacher.name}-ന് ആകെ ${assignedPeriods} പീരിയഡുകൾ അസൈൻ ചെയ്തിട്ടുണ്ട്; എന്നാൽ അനുവദനീയമായ പരമാവധി പരിധി ${effectiveMaxCapacity} ആണ് (${reasons.join(' | ')}).`,
        fix: `${teacher.name}-ന്റെ Max / Day കൂട്ടുക, Off/Blocked സ്ലോട്ടുകൾ കുറയ്ക്കുക, അല്ലെങ്കിൽ ചില പീരിയഡുകൾ മറ്റൊരു അധ്യാപകന് മാറ്റുക.`,
      });
    }

    if (strictMode && conc.minPerDay > 0 && assignedPeriods > 0) {
      const requiredMinTotal = conc.minPerDay * activeDays.length;
      if (assignedPeriods < requiredMinTotal) {
        findings.push({
          category: 'Constraint',
          target: `${teacher.name} (Min / Day: ${conc.minPerDay})`,
          reason: `Strict Mode-ൽ ${teacher.name}-ന് Min / Day = ${conc.minPerDay} പ്രകാരം ${activeDays.length} ദിവസത്തേക്ക് കുറഞ്ഞത് ${requiredMinTotal} പീരിയഡുകൾ വേണം; എന്നാൽ അസൈൻ ചെയ്തത് ${assignedPeriods} പീരിയഡുകൾ മാത്രമാണ്.`,
          fix: `${teacher.name}-ന് കൂടുതൽ പീരിയഡുകൾ നൽകുക അല്ലെങ്കിൽ Min / Day കുറയ്ക്കുക (അല്ലെങ്കിൽ Strict Mode ഓഫ് ചെയ്യുക).`,
        });
      }
    }

    if (strictMode && conc.maxContinuous > 0 && periodsPerDay > 0) {
      // Check if an assignment has more periods in a single class than maxContinuous allows easily
      for (const a of tAssignments) {
        const pCount = Number(a.periodsPerWeek ?? (a as unknown as Record<string, unknown>).periods ?? 0);
        const cls = classMap.get(a.classId);
        const clsName = cls?.name ?? a.classId;
        if (pCount > conc.maxContinuous * totalDays) {
          findings.push({
            category: 'Constraint',
            target: `${teacher.name} — Class ${clsName}`,
            reason: `Max Continuous = ${conc.maxContinuous} നിയന്ത്രണവും ${totalDays} ദിവസവും ചേർത്ത് Class ${clsName}-ലെ ${pCount} പീരിയഡുകൾ ക്രമീകരിക്കുന്നതിൽ തടസ്സം വരാം.`,
            fix: `${teacher.name}-ന്റെ Max Continuous കൂട്ടുക അല്ലെങ്കിൽ പീരിയഡുകൾ വിഭജിക്കുക.`,
          });
        }
      }
    }

    // Check locked slots for this teacher
    const tLocked = lockedByTeacher.get(teacher.id) ?? lockedByTeacher.get(teacher.name) ?? [];
    for (const ls of tLocked) {
      const anyLs = ls as unknown as Record<string, unknown>;
      const d = normalizeDay(String(anyLs.day ?? ''));
      const p = Number(anyLs.period ?? 0);
      if (d && (conc.offDays.has(d) || conc.unavailableSlots.has(slotKey(d, p)))) {
        findings.push({
          category: 'Reserve / Lock',
          target: `${teacher.name} (${d}, P${p})`,
          reason: `Locked slot (${d}, Period ${p}) അധ്യാപകന്റെ Off Day അല്ലെങ്കിൽ Blocked slot-മായി ഒത്തുപോകുന്നില്ല.`,
          fix: `${teacher.name}-ന്റെ Locked slot മാറ്റുക അല്ലെങ്കിൽ Off/Blocked സ്ലോട്ട് ഒഴിവാക്കുക.`,
        });
      }
    }
  }

  return findings;
}

function solveTimetable(
  institution: Institution,
  lockedSlots: TimetableSlot[],
  strictMode: boolean,
  flexibleMode: boolean,
  seed: number,
  maxMs: number,
): { result?: SolveResult; errorMessage?: string; details?: string[] } {
  const startTime = Date.now();
  const diagnostics = runDiagnostics(institution, lockedSlots, strictMode);

  if (strictMode && diagnostics.length > 0) {
    const detailedLines = diagnostics.map(
      (f, idx) =>
        `${idx + 1}. [${f.category}] ${f.target} — ${f.reason} | പരിഹാരം: ${f.fix}`,
    );
    return {
      errorMessage: `Strict Mode Error: ${diagnostics[0].target} — ${diagnostics[0].reason}`,
      details: detailedLines,
    };
  }

  const days = (institution.config?.days ?? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
    .map(normalizeDay)
    .filter(Boolean);
  const periodsPerDay = Number(institution.config?.periodsPerDay ?? 8);
  const classes = institution.classes ?? [];
  const teachers = institution.teachers ?? [];
  const assignments = getAssignments(institution);

  // Build atomic sessions from assignments
  interface SessionUnit {
    id: string;
    classId: string;
    className: string;
    subjectId: string;
    subjectName: string;
    teacherId: string;
    teacherName: string;
    locked?: TimetableSlot;
  }

  const classById = new Map<string, ClassGroup>();
  for (const c of classes) classById.set(c.id, c);

  const teacherById = new Map<string, Teacher>();
  for (const t of teachers) teacherById.set(t.id, t);

  const sessions: SessionUnit[] = [];
  for (const a of assignments) {
    const anyA = a as unknown as Record<string, unknown>;
    const count = Number(a.periodsPerWeek ?? anyA.periods ?? 0);
    const cls = classById.get(a.classId);
    const tchr = teacherById.get(a.teacherId);
    for (let i = 0; i < count; i++) {
      sessions.push({
        id: `${a.id ?? `${a.classId}-${a.subjectId}-${a.teacherId}`}-${i}`,
        classId: a.classId,
        className: cls?.name ?? String(anyA.className ?? a.classId),
        subjectId: a.subjectId,
        subjectName: String(anyA.subjectName ?? a.subjectId),
        teacherId: a.teacherId,
        teacherName: tchr?.name ?? String(anyA.teacherName ?? a.teacherId),
      });
    }
  }

  // Deterministic seeded PRNG
  let rngState = (seed || 123456) >>> 0;
  const rand = () => {
    rngState = (1664525 * rngState + 1013904223) >>> 0;
    return rngState / 0xffffffff;
  };

  const allKeys = getAllSlotKeys(institution);
  const totalSessions = sessions.length;

  let bestPlaced: TimetableSlot[] = [];
  let bestUnplaced: SessionUnit[] = [...sessions];

  const restarts = flexibleMode ? 18 : 10;

  for (let r = 0; r < restarts; r++) {
    if (cancelled || stopRequested || Date.now() - startTime > maxMs) {
      break;
    }

    const classBusy = new Set<string>(); // `${classId}::${day}::${period}`
    const teacherBusy = new Set<string>(); // `${teacherId}::${day}::${period}`
    const teacherDayCount = new Map<string, number>(); // `${teacherId}::${day}`
    const placed: TimetableSlot[] = [];
    const unplaced: SessionUnit[] = [];

    // Pre-place matching locked slots first
    const remainingLocked = [...lockedSlots];
    const remainingSessions: SessionUnit[] = [];

    for (const s of sessions) {
      const lockIdx = remainingLocked.findIndex((ls) => {
        const anyLs = ls as unknown as Record<string, unknown>;
        return (
          (anyLs.classId === s.classId || anyLs.className === s.className) &&
          (anyLs.teacherId === s.teacherId || anyLs.teacherName === s.teacherName) &&
          (!anyLs.subjectId || anyLs.subjectId === s.subjectId)
        );
      });

      if (lockIdx !== -1) {
        const ls = remainingLocked.splice(lockIdx, 1)[0];
        const anyLs = ls as unknown as Record<string, unknown>;
        const d = normalizeDay(String(anyLs.day ?? ''));
        const p = Number(anyLs.period ?? 0);
        const cKey = `${s.classId}::${d}::${p}`;
        const tKey = `${s.teacherId}::${d}::${p}`;
        if (!classBusy.has(cKey) && !teacherBusy.has(tKey)) {
          classBusy.add(cKey);
          teacherBusy.add(tKey);
          const tdKey = `${s.teacherId}::${d}`;
          teacherDayCount.set(tdKey, (teacherDayCount.get(tdKey) ?? 0) + 1);
          placed.push({
            ...(ls as TimetableSlot),
            day: d as TimetableSlot['day'],
            period: p,
            classId: s.classId,
            subjectId: s.subjectId,
            teacherId: s.teacherId,
          });
          continue;
        }
      }
      remainingSessions.push(s);
    }

    // Shuffle remaining sessions slightly per restart
    const ordered = [...remainingSessions].sort(() => rand() - 0.5);

    for (const s of ordered) {
      if (cancelled || Date.now() - startTime > maxMs) break;

      const tchr = teacherById.get(s.teacherId);
      const cls = classById.get(s.classId);
      const conc = tchr
        ? getTeacherConcessions(tchr, institution)
        : {
            maxContinuous: 0,
            maxPerDay: 0,
            minPerDay: 0,
            offDays: new Set<string>(),
            unavailableSlots: new Set<string>(),
          };
      const clsReserved = cls ? getClassReservedKeys(cls, institution) : new Set<string>();

      const candidates: { day: string; period: number; score: number }[] = [];

      for (const d of days) {
        if (strictMode && conc.offDays.has(d)) continue;
        if (!flexibleMode && conc.offDays.has(d)) continue;

        const currentDayLoad = teacherDayCount.get(`${s.teacherId}::${d}`) ?? 0;
        if (strictMode && conc.maxPerDay > 0 && currentDayLoad >= conc.maxPerDay) {
          continue;
        }
        if (!flexibleMode && conc.maxPerDay > 0 && currentDayLoad >= conc.maxPerDay) {
          continue;
        }

        for (let p = 1; p <= periodsPerDay; p++) {
          const sk = slotKey(d, p);
          const cKey = `${s.classId}::${d}::${p}`;
          const tKey = `${s.teacherId}::${d}::${p}`;

          if (classBusy.has(cKey) || teacherBusy.has(tKey)) continue;
          if (strictMode && clsReserved.has(sk)) continue;
          if (!flexibleMode && clsReserved.has(sk)) continue;

          if (
            strictMode &&
            (conc.unavailableSlots.has(sk) || conc.unavailableSlots.has(String(p)))
          ) {
            continue;
          }
          if (
            !flexibleMode &&
            (conc.unavailableSlots.has(sk) || conc.unavailableSlots.has(String(p)))
          ) {
            continue;
          }

          // Check consecutive periods for teacher if strictMode is enabled
          if (strictMode && conc.maxContinuous > 0) {
            let run = 1;
            let prev = p - 1;
            while (prev >= 1 && teacherBusy.has(`${s.teacherId}::${d}::${prev}`)) {
              run++;
              prev--;
            }
            let next = p + 1;
            while (next <= periodsPerDay && teacherBusy.has(`${s.teacherId}::${d}::${next}`)) {
              run++;
              next++;
            }
            if (run > conc.maxContinuous) continue;
          }

          let score = rand() * 10;
          if (flexibleMode) {
            if (conc.offDays.has(d)) score -= 50;
            if (clsReserved.has(sk)) score -= 40;
            if (conc.maxPerDay > 0 && currentDayLoad >= conc.maxPerDay) score -= 30;
            if (conc.unavailableSlots.has(sk)) score -= 35;
          }

          candidates.push({ day: d, period: p, score });
        }
      }

      if (candidates.length === 0) {
        unplaced.push(s);
      } else {
        candidates.sort((a, b) => b.score - a.score);
        const chosen = candidates[0];
        classBusy.add(`${s.classId}::${chosen.day}::${chosen.period}`);
        teacherBusy.add(`${s.teacherId}::${chosen.day}::${chosen.period}`);
        const tdKey = `${s.teacherId}::${chosen.day}`;
        teacherDayCount.set(tdKey, (teacherDayCount.get(tdKey) ?? 0) + 1);
        placed.push({
          id: s.id,
          classId: s.classId,
          subjectId: s.subjectId,
          teacherId: s.teacherId,
          day: chosen.day as TimetableSlot['day'],
          period: chosen.period,
        });
      }
    }

    if (placed.length > bestPlaced.length) {
      bestPlaced = placed;
      bestUnplaced = unplaced;
    }

    self.postMessage({
      type: 'progress',
      placedSessions: bestPlaced.length,
      totalSessions,
      phase: `Pass ${r + 1}/${restarts}`,
      message: `Pass ${r + 1}/${restarts}: ${bestPlaced.length}/${totalSessions} slots placed`,
    });

    if (bestUnplaced.length === 0 && !strictMode) {
      break;
    }
    if (bestUnplaced.length === 0 && strictMode) {
      // Verify Min/Day in strict mode
      let minOk = true;
      for (const t of teachers) {
        const conc = getTeacherConcessions(t, institution);
        if (conc.minPerDay > 0) {
          for (const d of days) {
            if (conc.offDays.has(d)) continue;
            const cnt = teacherDayCount.get(`${t.id}::${d}`) ?? 0;
            if (cnt < conc.minPerDay) {
              minOk = false;
              break;
            }
          }
        }
        if (!minOk) break;
      }
      if (minOk) break;
    }
  }

  if (bestUnplaced.length > 0 && !flexibleMode) {
    const reasonMap = new Map<string, number>();
    for (const u of bestUnplaced) {
      const label = `${u.teacherName} (Class ${u.className} - ${u.subjectName})`;
      reasonMap.set(label, (reasonMap.get(label) ?? 0) + 1);
    }

    const detailedList = Array.from(reasonMap.entries()).map(
      ([label, missingCount], index) => {
        const diagMatch = diagnostics.find(
          (d) =>
            d.target.toLowerCase().includes(label.split(' ')[0].toLowerCase()) ||
            d.target.toLowerCase().includes(label.split('Class ')[1]?.split(' ')[0]?.toLowerCase() ?? ''),
        );
        if (diagMatch) {
          return `${index + 1}. [${diagMatch.category}] ${label} (${missingCount} പീരിയഡ് ബാക്കി): ${diagMatch.reason} | പരിഹാരം: ${diagMatch.fix}`;
        }
        return `${index + 1}. [Constraint / Slot Conflict] ${label} (${missingCount} പീരിയഡ് ബാക്കി): അധ്യാപകന്റെ Max Continuous / Max per Day / Off-day അല്ലെങ്കിൽ Class Reserved/Locked സ്ലോട്ടുകൾ കാരണം ഈ ${missingCount} പീരിയഡ് ഒഴിവുള്ള സമയത്ത് ചേർക്കാൻ കഴിഞ്ഞില്ല | പരിഹാരം: ബന്ധപ്പെട്ട അധ്യാപകന്റെ Max/Day അല്ലെങ്കിൽ Class Reserved/Locked സ്ലോട്ടുകൾ പരിശോധിക്കുക.`;
      },
    );

    return {
      errorMessage:
        diagnostics[0]?.reason ??
        `${bestUnplaced.length} പീരിയഡുകൾ ചേർക്കാൻ കഴിഞ്ഞില്ല (${detailedList[0] ?? 'Constraint / Reserve conflict'}).`,
      details: detailedList,
    };
  }

  const solveResult: SolveResult = {
    slots: bestPlaced,
    unassignedCount: bestUnplaced.length,
    totalSlots: allKeys.length,
    score: bestPlaced.length,
  } as unknown as SolveResult;

  return { result: solveResult };
}

self.onmessage = (event: MessageEvent<WorkerIncomingMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'cancel') {
    cancelled = true;
    self.close();
    return;
  }

  if (msg.type === 'stop') {
    stopRequested = true;
    return;
  }

  if (msg.type === 'start') {
    cancelled = false;
    stopRequested = false;

    const strictMode = Boolean(msg.strictMode);
    const flexibleMode = strictMode ? false : Boolean(msg.flexibleMode);
    const seed =
      typeof msg.options?.seed === 'number'
        ? msg.options.seed
        : Math.floor(Math.random() * 2 ** 31);
    const maxMs = typeof msg.options?.maxMs === 'number' ? msg.options.maxMs : 6000;

    const outcome = solveTimetable(
      msg.institution,
      msg.lockedSlots ?? [],
      strictMode,
      flexibleMode,
      seed,
      maxMs,
    );

    if (outcome.errorMessage) {
      self.postMessage({
        type: 'error',
        message: outcome.errorMessage,
        details: outcome.details ?? [outcome.errorMessage],
      });
      return;
    }

    self.postMessage({
      type: 'done',
      result: outcome.result,
    });
  }
};