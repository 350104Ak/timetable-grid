import type {
  ClassGroup,
  Institution,
  SolveResult,
  Teacher,
  TimetableSlot,
} from '../types/timetable';

type LooseRecord = Record<string, unknown>;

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

interface DiagnosticItem {
  code: 'TEACHER_OVERLOAD' | 'TEACHER_OFF_DAY' | 'TEACHER_BLOCKED_SLOT' | 'TEACHER_MIN_DAY' | 'TEACHER_MAX_CONT' | 'CLASS_CAPACITY' | 'LOCK_CONFLICT';
  severity: 'HARD' | 'SOFT';
  teacherName?: string;
  className?: string;
  subjectName?: string;
  slot?: string;
  exactCause: string;
  exactFix: string;
}

let cancelled = false;
let stopRequested = false;

function normalizeDay(day: string): string {
  return String(day ?? '').trim();
}

function slotKey(day: string, period: number): string {
  return `${normalizeDay(day)}::${period}`;
}

function getConfigDaysAndPeriods(institution: Institution): {
  days: string[];
  periodsPerDay: number;
} {
  const cfg = (institution.config ?? {}) as unknown as LooseRecord;
  const rawDays = Array.isArray(cfg.days)
    ? cfg.days
    : Array.isArray(cfg.workingDays)
      ? cfg.workingDays
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = rawDays.map((d) => normalizeDay(String(d))).filter(Boolean);
  const periodsPerDay =
    Number(cfg.periodsPerDay ?? cfg.totalPeriods ?? cfg.periods ?? 8) || 8;
  return { days, periodsPerDay };
}

function getTeacherConcessions(teacher: Teacher, institution: Institution) {
  const anyTeacher = teacher as unknown as LooseRecord;
  const anyInst = institution as unknown as LooseRecord;
  const concessionMap =
    (anyInst.concessions as Record<string, LooseRecord> | undefined) ??
    (anyInst.teacherConcessions as Record<string, LooseRecord> | undefined) ??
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
      ...((Array.isArray(anyTeacher.unavailableSlots)
        ? anyTeacher.unavailableSlots
        : []) as string[]),
      ...((Array.isArray(anyTeacher.blockedSlots)
        ? anyTeacher.blockedSlots
        : []) as string[]),
      ...((Array.isArray(tConc.unavailableSlots)
        ? tConc.unavailableSlots
        : []) as string[]),
      ...((Array.isArray(tConc.blockedSlots)
        ? tConc.blockedSlots
        : []) as string[]),
    ].map(String),
  );

  return { maxContinuous, maxPerDay, minPerDay, offDays, unavailableSlots };
}

function getClassReservedKeys(
  cls: ClassGroup,
  institution: Institution,
): Set<string> {
  const anyCls = cls as unknown as LooseRecord;
  const anyInst = institution as unknown as LooseRecord;
  const reserved = new Set<string>();

  const directReserved = Array.isArray(anyCls.reservedSlots)
    ? anyCls.reservedSlots
    : [];
  const blockedCls = Array.isArray(anyCls.blockedSlots)
    ? anyCls.blockedSlots
    : [];
  const instBlocked = Array.isArray(anyInst.blockedSlots)
    ? anyInst.blockedSlots
    : [];

  for (const item of [...directReserved, ...blockedCls, ...instBlocked]) {
    if (typeof item === 'string') {
      reserved.add(item);
    } else if (item && typeof item === 'object') {
      const obj = item as LooseRecord;
      if (!obj.classId || obj.classId === cls.id || obj.className === cls.name) {
        if (obj.day !== undefined && obj.period !== undefined) {
          reserved.add(slotKey(String(obj.day), Number(obj.period)));
        }
      }
    }
  }
  return reserved;
}

function getAssignments(institution: Institution): LooseRecord[] {
  const anyInst = institution as unknown as LooseRecord;
  if (Array.isArray(anyInst.assignments) && anyInst.assignments.length > 0) {
    return anyInst.assignments as LooseRecord[];
  }
  if (Array.isArray(anyInst.subjectAssignments)) {
    return anyInst.subjectAssignments as LooseRecord[];
  }
  return [];
}

function getAllSlotKeys(institution: Institution): string[] {
  const { days, periodsPerDay } = getConfigDaysAndPeriods(institution);
  const keys: string[] = [];
  for (const d of days) {
    for (let p = 1; p <= periodsPerDay; p++) {
      keys.push(slotKey(d, p));
    }
  }
  return keys;
}

function buildDiagnostics(
  institution: Institution,
  lockedSlots: TimetableSlot[],
  strictMode: boolean,
): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  const { days, periodsPerDay } = getConfigDaysAndPeriods(institution);
  const totalDays = days.length;
  const teachers = institution.teachers ?? [];
  const classes = institution.classes ?? [];
  const assignments = getAssignments(institution);

  const lockedByClass = new Map<string, TimetableSlot[]>();
  const lockedByTeacher = new Map<string, TimetableSlot[]>();

  for (const ls of lockedSlots) {
    const anyLs = ls as unknown as LooseRecord;
    const cKey = String(anyLs.classId ?? anyLs.className ?? '');
    const tKey = String(anyLs.teacherId ?? anyLs.teacherName ?? '');
    if (cKey) lockedByClass.set(cKey, [...(lockedByClass.get(cKey) ?? []), ls]);
    if (tKey) lockedByTeacher.set(tKey, [...(lockedByTeacher.get(tKey) ?? []), ls]);
  }

  // 1. Class capacity & reserve/lock checks
  for (const cls of classes) {
    const clsAssignments = assignments.filter(
      (a) =>
        String(a.classId ?? '') === cls.id ||
        String(a.className ?? '') === cls.name,
    );
    const neededPeriods = clsAssignments.reduce(
      (sum, a) => sum + Number(a.periodsPerWeek ?? a.periods ?? 0),
      0,
    );
    const reservedKeys = getClassReservedKeys(cls, institution);
    const usableSlots = Math.max(0, totalDays * periodsPerDay - reservedKeys.size);

    if (neededPeriods > usableSlots) {
      items.push({
        code: 'CLASS_CAPACITY',
        severity: 'HARD',
        className: cls.name,
        exactCause: `Class ${cls.name}: ആകെ ${neededPeriods} പീരിയഡ് ആവശ്യമുണ്ട്; Reserved/Blocked (${reservedKeys.size}) കഴിച്ച് ${usableSlots} സ്ലോട്ടുകൾ മാത്രമേ ഉള്ളൂ.`,
        exactFix: `Classes / Reserve → Class ${cls.name}-ന്റെ Reserved/Blocked സ്ലോട്ടുകൾ കുറയ്ക്കുക അല്ലെങ്കിൽ ആകെ പീരിയഡുകൾ ${usableSlots}-ൽ താഴെയാക്കുക.`,
      });
    }

    const clsLocked = lockedByClass.get(cls.id) ?? lockedByClass.get(cls.name) ?? [];
    for (const ls of clsLocked) {
      const anyLs = ls as unknown as LooseRecord;
      const d = normalizeDay(String(anyLs.day ?? ''));
      const p = Number(anyLs.period ?? 0);
      if (d && p > 0 && reservedKeys.has(slotKey(d, p))) {
        items.push({
          code: 'LOCK_CONFLICT',
          severity: 'HARD',
          className: cls.name,
          slot: `${d} P${p}`,
          exactCause: `Class ${cls.name} (${d}, P${p}): Lock ചെയ്ത സ്ലോട്ട് Reserved/Blocked ആയി മാർക്ക് ചെയ്തിരിക്കുന്നു.`,
          exactFix: `Reserve/Lock Grid → ${d} Period ${p}-ലെ Reserve മാറ്റുക അല്ലെങ്കിൽ ആ Lock അൺലോക്ക് ചെയ്യുക.`,
        });
      }
    }
  }

  // 2. Teacher concessions & capacity checks
  for (const teacher of teachers) {
    const tAssignments = assignments.filter(
      (a) =>
        String(a.teacherId ?? '') === teacher.id ||
        String(a.teacherName ?? '') === teacher.name ||
        (Array.isArray(a.teacherIds) && a.teacherIds.includes(teacher.id)),
    );
    const assignedPeriods = tAssignments.reduce(
      (sum, a) => sum + Number(a.periodsPerWeek ?? a.periods ?? 0),
      0,
    );
    const conc = getTeacherConcessions(teacher, institution);
    const activeDays = days.filter((d) => !conc.offDays.has(d));

    let availableSlots = 0;
    for (const d of activeDays) {
      for (let p = 1; p <= periodsPerDay; p++) {
        const k = slotKey(d, p);
        if (!conc.unavailableSlots.has(k) && !conc.unavailableSlots.has(String(p))) {
          availableSlots++;
        }
      }
    }

    const maxByDaily =
      conc.maxPerDay > 0 ? conc.maxPerDay * activeDays.length : Infinity;
    const effectiveMax = Math.min(availableSlots, maxByDaily);

    if (assignedPeriods > effectiveMax) {
      const breakdown: string[] = [];
      if (conc.maxPerDay > 0 && conc.maxPerDay * activeDays.length < assignedPeriods) {
        breakdown.push(
          `Max/Day=${conc.maxPerDay} × Active Days(${activeDays.length}) = ${conc.maxPerDay * activeDays.length}`,
        );
      }
      if (conc.offDays.size > 0) {
        breakdown.push(`Off Days=${Array.from(conc.offDays).join(', ')}`);
      }
      if (conc.unavailableSlots.size > 0) {
        breakdown.push(`Blocked=${conc.unavailableSlots.size}`);
      }
      items.push({
        code: 'TEACHER_OVERLOAD',
        severity: 'HARD',
        teacherName: teacher.name,
        exactCause: `Teacher ${teacher.name}: ${assignedPeriods} പീരിയഡ് അസൈൻ ചെയ്തിട്ടുണ്ട്; പരമാവധി അനുവദനീയമായത് ${effectiveMax} മാത്രം (${breakdown.join(', ') || 'Slot limit'}).`,
        exactFix: `Concessions → ${teacher.name}-ന്റെ Max/Day കൂട്ടുക, Off/Blocked സ്ലോട്ടുകൾ നീക്കുക, അല്ലെങ്കിൽ ${assignedPeriods - effectiveMax} പീരിയഡ് മറ്റൊരു ടീച്ചർക്ക് മാറ്റുക.`,
      });
    }

    if (strictMode && conc.minPerDay > 0 && assignedPeriods > 0) {
      const minRequired = conc.minPerDay * activeDays.length;
      if (assignedPeriods < minRequired) {
        items.push({
          code: 'TEACHER_MIN_DAY',
          severity: 'HARD',
          teacherName: teacher.name,
          exactCause: `Teacher ${teacher.name} (Hard Mode): Min/Day=${conc.minPerDay} പ്രകാരം ${minRequired} പീരിയഡ് വേണം; ഉള്ളത് ${assignedPeriods} മാത്രം.`,
          exactFix: `Concessions → ${teacher.name}-ന്റെ Min/Day കുറയ്ക്കുക, കൂടുതൽ പീരിയഡ് നൽകുക, അല്ലെങ്കിൽ Soft Mode-ലേക്ക് മാറ്റുക.`,
        });
      }
    }

    if (conc.maxContinuous > 0 && periodsPerDay > 0) {
      for (const a of tAssignments) {
        const pCount = Number(a.periodsPerWeek ?? a.periods ?? 0);
        const clsName = String(a.className ?? a.classId ?? '');
        if (pCount > conc.maxContinuous * totalDays) {
          items.push({
            code: 'TEACHER_MAX_CONT',
            severity: 'SOFT',
            teacherName: teacher.name,
            className: clsName,
            exactCause: `Teacher ${teacher.name} (Class ${clsName}): Max Continuous=${conc.maxContinuous} നിയന്ത്രണം കാരണം ${pCount} പീരിയഡുകൾ വിന്യസിക്കാൻ പ്രയാസം.`,
            exactFix: `Concessions → ${teacher.name}-ന്റെ Max Continuous കൂട്ടുക അല്ലെങ്കിൽ ക്ലാസ് വിഭജിക്കുക.`,
          });
        }
      }
    }

    const tLocked = lockedByTeacher.get(teacher.id) ?? lockedByTeacher.get(teacher.name) ?? [];
    for (const ls of tLocked) {
      const anyLs = ls as unknown as LooseRecord;
      const d = normalizeDay(String(anyLs.day ?? ''));
      const p = Number(anyLs.period ?? 0);
      if (d && conc.offDays.has(d)) {
        items.push({
          code: 'TEACHER_OFF_DAY',
          severity: 'HARD',
          teacherName: teacher.name,
          slot: `${d} P${p}`,
          exactCause: `Teacher ${teacher.name} (${d}, P${p}): Lock ചെയ്ത ദിവസം ടീച്ചറുടെ Off Day ആണ്.`,
          exactFix: `Concessions / Locks → ${teacher.name}-ന്റെ ${d} Off Day മാറ്റുക അല്ലെങ്കിൽ ആ Lock നീക്കുക.`,
        });
      } else if (
        d &&
        p > 0 &&
        (conc.unavailableSlots.has(slotKey(d, p)) || conc.unavailableSlots.has(String(p)))
      ) {
        items.push({
          code: 'TEACHER_BLOCKED_SLOT',
          severity: 'HARD',
          teacherName: teacher.name,
          slot: `${d} P${p}`,
          exactCause: `Teacher ${teacher.name} (${d}, P${p}): Lock ചെയ്ത സ്ലോട്ട് ടീച്ചർക്ക് Blocked ആണ്.`,
          exactFix: `Concessions / Locks → ${teacher.name}-ന്റെ ${d} P${p} unblock ചെയ്യുക.`,
        });
      }
    }
  }

  return items;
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
  const diagnostics = buildDiagnostics(institution, lockedSlots, strictMode);

  // HARD MODE (Strict): Stop immediately with exact teacher/class/lock diagnostics
  if (strictMode && diagnostics.length > 0) {
    const detailedLines = diagnostics.map(
      (d, i) =>
        `${i + 1}. [HARD - ${d.code}] ${d.exactCause} → Fix: ${d.exactFix}`,
    );
    return {
      errorMessage: `Hard Mode Blocked: ${diagnostics[0].exactCause}`,
      details: detailedLines,
    };
  }

  const { days, periodsPerDay } = getConfigDaysAndPeriods(institution);
  const classes = institution.classes ?? [];
  const teachers = institution.teachers ?? [];
  const assignments = getAssignments(institution);

  interface SessionUnit {
    id: string;
    classId: string;
    className: string;
    subjectId: string;
    subjectName: string;
    teacherId: string;
    teacherName: string;
  }

  const classById = new Map<string, ClassGroup>();
  for (const c of classes) classById.set(c.id, c);

  const teacherById = new Map<string, Teacher>();
  for (const t of teachers) teacherById.set(t.id, t);

  const sessions: SessionUnit[] = [];
  for (const a of assignments) {
    const count = Number(a.periodsPerWeek ?? a.periods ?? 0);
    const cId = String(a.classId ?? '');
    const sId = String(a.subjectId ?? '');
    const tId = String(a.teacherId ?? '');
    const cls = classById.get(cId);
    const tchr = teacherById.get(tId);
    for (let i = 0; i < count; i++) {
      sessions.push({
        id: `${String(a.id ?? `${cId}-${sId}-${tId}`)}-${i}`,
        classId: cId,
        className: cls?.name ?? String(a.className ?? cId),
        subjectId: sId,
        subjectName: String(a.subjectName ?? sId),
        teacherId: tId,
        teacherName: tchr?.name ?? String(a.teacherName ?? tId),
      });
    }
  }

  let rngState = (seed || 123456) >>> 0;
  const rand = () => {
    rngState = (1664525 * rngState + 1013904223) >>> 0;
    return rngState / 0xffffffff;
  };

  const allKeys = getAllSlotKeys(institution);
  const totalSessions = sessions.length;

  let bestPlaced: LooseRecord[] = [];
  let bestUnplaced: SessionUnit[] = [...sessions];
  let bestViolations: string[] = [];

  const restarts = flexibleMode ? 20 : 12;

  for (let r = 0; r < restarts; r++) {
    if (cancelled || stopRequested || Date.now() - startTime > maxMs) break;

    const classBusy = new Set<string>();
    const teacherBusy = new Set<string>();
    const teacherDayCount = new Map<string, number>();
    const placed: LooseRecord[] = [];
    const unplaced: SessionUnit[] = [];
    const violations: string[] = [];

    const remainingLocked = [...lockedSlots];
    const remainingSessions: SessionUnit[] = [];

    for (const s of sessions) {
      const lockIdx = remainingLocked.findIndex((ls) => {
        const anyLs = ls as unknown as LooseRecord;
        return (
          (String(anyLs.classId ?? '') === s.classId ||
            String(anyLs.className ?? '') === s.className) &&
          (String(anyLs.teacherId ?? '') === s.teacherId ||
            String(anyLs.teacherName ?? '') === s.teacherName) &&
          (!anyLs.subjectId || String(anyLs.subjectId) === s.subjectId)
        );
      });

      if (lockIdx !== -1) {
        const ls = remainingLocked.splice(lockIdx, 1)[0] as unknown as LooseRecord;
        const d = normalizeDay(String(ls.day ?? ''));
        const p = Number(ls.period ?? 0);
        const cKey = `${s.classId}::${d}::${p}`;
        const tKey = `${s.teacherId}::${d}::${p}`;
        if (!classBusy.has(cKey) && !teacherBusy.has(tKey)) {
          classBusy.add(cKey);
          teacherBusy.add(tKey);
          const tdKey = `${s.teacherId}::${d}`;
          teacherDayCount.set(tdKey, (teacherDayCount.get(tdKey) ?? 0) + 1);
          placed.push({
            ...ls,
            day: d,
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

      const candidates: { day: string; period: number; score: number; note?: string }[] = [];

      for (const d of days) {
        const isOff = conc.offDays.has(d);
        if (!flexibleMode && isOff) continue;

        const currentDayLoad = teacherDayCount.get(`${s.teacherId}::${d}`) ?? 0;
        const overDaily = conc.maxPerDay > 0 && currentDayLoad >= conc.maxPerDay;
        if (!flexibleMode && overDaily) continue;

        for (let p = 1; p <= periodsPerDay; p++) {
          const sk = slotKey(d, p);
          const cKey = `${s.classId}::${d}::${p}`;
          const tKey = `${s.teacherId}::${d}::${p}`;

          if (classBusy.has(cKey) || teacherBusy.has(tKey)) continue;

          const isReserved = clsReserved.has(sk);
          const isBlocked =
            conc.unavailableSlots.has(sk) || conc.unavailableSlots.has(String(p));

          if (!flexibleMode && (isReserved || isBlocked)) continue;

          let run = 1;
          if (conc.maxContinuous > 0) {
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
            if (!flexibleMode && run > conc.maxContinuous) continue;
          }

          let score = rand() * 10;
          const notes: string[] = [];

          if (flexibleMode) {
            if (isOff) {
              score -= 120;
              notes.push(`Off Day (${d}) ലംഘിച്ചു`);
            }
            if (isReserved) {
              score -= 90;
              notes.push(`Reserved slot (${d} P${p}) ഉപയോഗിച്ചു`);
            }
            if (overDaily) {
              score -= 70;
              notes.push(`Max/Day (${conc.maxPerDay}) കടന്നു`);
            }
            if (isBlocked) {
              score -= 80;
              notes.push(`Blocked slot (${d} P${p}) ഉപയോഗിച്ചു`);
            }
            if (conc.maxContinuous > 0 && run > conc.maxContinuous) {
              score -= 50;
              notes.push(`Max Continuous (${conc.maxContinuous}) കടന്നു`);
            }
          }

          candidates.push({
            day: d,
            period: p,
            score,
            note: notes.length > 0 ? notes.join(', ') : undefined,
          });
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
          day: chosen.day,
          period: chosen.period,
        });
        if (chosen.note) {
          violations.push(
            `[SOFT] ${s.teacherName} (Class ${s.className}, ${chosen.day} P${chosen.period}): ${chosen.note}`,
          );
        }
      }
    }

    if (placed.length > bestPlaced.length) {
      bestPlaced = placed;
      bestUnplaced = unplaced;
      bestViolations = violations;
    }

    self.postMessage({
      type: 'progress',
      placedSessions: bestPlaced.length,
      totalSessions,
      phase: `${flexibleMode ? 'Soft' : 'Normal'} Pass ${r + 1}/${restarts}`,
      message: `${flexibleMode ? 'Soft' : 'Normal'} Pass ${r + 1}/${restarts}: ${bestPlaced.length}/${totalSessions} slots placed`,
    });

    if (bestUnplaced.length === 0) break;
  }

  // NORMAL MODE (not strict, not flexible): if unplaced > 0, return exact teacher/class diagnostics
  if (!flexibleMode && bestUnplaced.length > 0) {
    const grouped = new Map<string, number>();
    for (const u of bestUnplaced) {
      const key = `${u.teacherName} | Class ${u.className} | ${u.subjectName}`;
      grouped.set(key, (grouped.get(key) ?? 0) + 1);
    }

    const details = Array.from(grouped.entries()).map(([key, count], idx) => {
      const [tName, cLabel, sName] = key.split(' | ');
      const match = diagnostics.find(
        (d) =>
          (d.teacherName && d.teacherName === tName) ||
          (d.className && cLabel.includes(d.className)),
      );
      if (match) {
        return `${idx + 1}. ${tName} (${cLabel}, ${sName}) — ${count} പീരിയഡ് ബാക്കി: ${match.exactCause} → Fix: ${match.exactFix}`;
      }
      return `${idx + 1}. ${tName} (${cLabel}, ${sName}) — ${count} പീരിയഡ് ബാക്കി: Max/Day, Off-day, അല്ലെങ്കിൽ Class Reserve/Lock കാരണം ഒഴിവുള്ള സ്ലോട്ട് ഇല്ല → Fix: Soft Mode ഓൺ ചെയ്യുക അല്ലെങ്കിൽ ${tName}-ന്റെ Concessions പരിശോധിക്കുക.`;
    });

    return {
      errorMessage:
        diagnostics[0]?.exactCause ??
        `${bestUnplaced.length} പീരിയഡുകൾ ചേർക്കാൻ കഴിഞ്ഞില്ല. Soft Mode ഉപയോഗിച്ച് ജനറേറ്റ് ചെയ്യാം.`,
      details,
    };
  }

  // SOFT MODE (flexibleMode): always return generated timetable (with soft violations note if any)
  const solveResult = {
    slots: bestPlaced as unknown as TimetableSlot[],
    unassignedCount: bestUnplaced.length,
    totalSlots: allKeys.length,
    score: bestPlaced.length,
    violations: bestViolations.slice(0, 30),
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
