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

interface ConcessionOverride {
  teacherId: string;
  field: 'maxPerDay' | 'minPerDay' | 'maxContinuous' | 'unavailableSlots';
  label: string;
}

interface TeacherConcessionData {
  maxContinuous: number;
  maxPerDay: number;
  minPerDay: number;
  offDays: Set<string>;
  unavailableSlots: Set<string>;
}

interface SessionUnit {
  id: string;
  classId: string;
  className: string;
  subjectId: string;
  subjectName: string;
  teacherId: string;
  teacherName: string;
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

function getTeacherConcessions(
  teacher: Teacher,
  institution: Institution,
  overrides: ConcessionOverride[] = [],
): TeacherConcessionData {
  const anyTeacher = teacher as unknown as LooseRecord;
  const anyInst = institution as unknown as LooseRecord;
  const concessionMap =
    (anyInst.concessions as Record<string, LooseRecord> | undefined) ??
    (anyInst.teacherConcessions as Record<string, LooseRecord> | undefined) ??
    {};
  const tConc = concessionMap[teacher.id] ?? concessionMap[teacher.name] ?? {};

  let maxContinuous =
    Number(
      anyTeacher.maxContinuous ??
        anyTeacher.maxConsecutive ??
        tConc.maxContinuous ??
        tConc.maxConsecutive ??
        0,
    ) || 0;

  let maxPerDay =
    Number(
      anyTeacher.maxPerDay ??
        anyTeacher.maxPeriodsPerDay ??
        tConc.maxPerDay ??
        tConc.maxPeriodsPerDay ??
        0,
    ) || 0;

  let minPerDay =
    Number(
      anyTeacher.minPerDay ??
        anyTeacher.minPeriodsPerDay ??
        tConc.minPerDay ??
        tConc.minPeriodsPerDay ??
        0,
    ) || 0;

  // Off-days are NEVER altered automatically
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

  for (const ov of overrides) {
    if (ov.teacherId !== teacher.id) continue;
    if (ov.field === 'maxPerDay') maxPerDay = 0;
    if (ov.field === 'minPerDay') minPerDay = 0;
    if (ov.field === 'maxContinuous') maxContinuous = 0;
    if (ov.field === 'unavailableSlots') unavailableSlots.clear();
  }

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

function buildSessions(institution: Institution): {
  sessions: SessionUnit[];
  classById: Map<string, ClassGroup>;
  teacherById: Map<string, Teacher>;
} {
  const classes = institution.classes ?? [];
  const teachers = institution.teachers ?? [];
  const assignments = getAssignments(institution);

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

  return { sessions, classById, teacherById };
}

function runPlacementPass(
  institution: Institution,
  lockedSlots: TimetableSlot[],
  sessions: SessionUnit[],
  classById: Map<string, ClassGroup>,
  teacherById: Map<string, Teacher>,
  options: {
    allowOffDayViolation: boolean;
    allowReservedViolation: boolean;
    allowTeacherBlockedViolation: boolean;
    allowMaxPerDayViolation: boolean;
    allowMaxContinuousViolation: boolean;
    overrides: ConcessionOverride[];
    restarts: number;
    seed: number;
    deadline: number;
  },
): {
  placed: LooseRecord[];
  unplaced: SessionUnit[];
  violations: string[];
} {
  const { days, periodsPerDay } = getConfigDaysAndPeriods(institution);
  let rngState = (options.seed || 123456) >>> 0;
  const rand = () => {
    rngState = (1664525 * rngState + 1013904223) >>> 0;
    return rngState / 0xffffffff;
  };

  let bestPlaced: LooseRecord[] = [];
  let bestUnplaced: SessionUnit[] = [...sessions];
  let bestViolations: string[] = [];

  for (let r = 0; r < options.restarts; r++) {
    if (cancelled || stopRequested || Date.now() > options.deadline) break;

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
      if (cancelled || Date.now() > options.deadline) break;

      const tchr = teacherById.get(s.teacherId);
      const cls = classById.get(s.classId);
      const conc = tchr
        ? getTeacherConcessions(tchr, institution, options.overrides)
        : {
            maxContinuous: 0,
            maxPerDay: 0,
            minPerDay: 0,
            offDays: new Set<string>(),
            unavailableSlots: new Set<string>(),
          };
      const clsReserved = cls ? getClassReservedKeys(cls, institution) : new Set<string>();

      const candidates: {
        day: string;
        period: number;
        score: number;
        notes: string[];
      }[] = [];

      for (const d of days) {
        const isOff = conc.offDays.has(d);
        if (isOff && !options.allowOffDayViolation) continue;

        const currentDayLoad = teacherDayCount.get(`${s.teacherId}::${d}`) ?? 0;
        const overDaily = conc.maxPerDay > 0 && currentDayLoad >= conc.maxPerDay;
        if (overDaily && !options.allowMaxPerDayViolation) continue;

        for (let p = 1; p <= periodsPerDay; p++) {
          const sk = slotKey(d, p);
          if (
            classBusy.has(`${s.classId}::${d}::${p}`) ||
            teacherBusy.has(`${s.teacherId}::${d}::${p}`)
          ) {
            continue;
          }

          const isReserved = clsReserved.has(sk);
          if (isReserved && !options.allowReservedViolation) continue;

          const isBlocked =
            conc.unavailableSlots.has(sk) || conc.unavailableSlots.has(String(p));
          if (isBlocked && !options.allowTeacherBlockedViolation) continue;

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
            if (run > conc.maxContinuous && !options.allowMaxContinuousViolation) {
              continue;
            }
          }

          let score = rand() * 10;
          const notes: string[] = [];
          if (isOff) {
            score -= 150;
            notes.push(`Off-day (${d})`);
          }
          if (isReserved) {
            score -= 110;
            notes.push(`Reserved (${d} P${p})`);
          }
          if (isBlocked) {
            score -= 95;
            notes.push(`Blocked (${d} P${p})`);
          }
          if (overDaily) {
            score -= 75;
            notes.push(`Max/Day (${conc.maxPerDay})`);
          }
          if (conc.maxContinuous > 0 && run > conc.maxContinuous) {
            score -= 55;
            notes.push(`MaxCont (${conc.maxContinuous})`);
          }

          candidates.push({ day: d, period: p, score, notes });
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
        if (chosen.notes.length > 0) {
          violations.push(
            `${s.teacherName} (Class ${s.className}, ${chosen.day} P${chosen.period}): ${chosen.notes.join(', ')}`,
          );
        }
      }
    }

    if (
      placed.length > bestPlaced.length ||
      (placed.length === bestPlaced.length && violations.length < bestViolations.length)
    ) {
      bestPlaced = placed;
      bestUnplaced = unplaced;
      bestViolations = violations;
    }

    if (bestUnplaced.length === 0 && bestViolations.length === 0) break;
  }

  return {
    placed: bestPlaced,
    unplaced: bestUnplaced,
    violations: bestViolations,
  };
}

function buildExactConcessionPlan(
  institution: Institution,
  lockedSlots: TimetableSlot[],
  sessions: SessionUnit[],
  classById: Map<string, ClassGroup>,
  teacherById: Map<string, Teacher>,
  baselineUnplaced: number,
  seed: number,
  deadline: number,
): { errorCount: number; bestSummary: string; lines: string[] } {
  const teachers = institution.teachers ?? [];
  const pool: ConcessionOverride[] = [];

  for (const t of teachers) {
    const conc = getTeacherConcessions(t, institution);
    if (conc.maxPerDay > 0) {
      pool.push({
        teacherId: t.id,
        field: 'maxPerDay',
        label: `${t.name} -> Max/Day (${conc.maxPerDay}) നീക്കുക`,
      });
    }
    if (conc.minPerDay > 0) {
      pool.push({
        teacherId: t.id,
        field: 'minPerDay',
        label: `${t.name} -> Min/Day (${conc.minPerDay}) നീക്കുക`,
      });
    }
    if (conc.maxContinuous > 0) {
      pool.push({
        teacherId: t.id,
        field: 'maxContinuous',
        label: `${t.name} -> Max Continuous (${conc.maxContinuous}) നീക്കുക`,
      });
    }
    if (conc.unavailableSlots.size > 0) {
      pool.push({
        teacherId: t.id,
        field: 'unavailableSlots',
        label: `${t.name} -> Blocked Periods (${conc.unavailableSlots.size}) നീക്കുക`,
      });
    }
  }

  const evaluated: { combo: ConcessionOverride[]; unplaced: number }[] = [];

  for (const item of pool) {
    if (Date.now() > deadline) break;
    const pass = runPlacementPass(
      institution,
      lockedSlots,
      sessions,
      classById,
      teacherById,
      {
        allowOffDayViolation: false,
        allowReservedViolation: false,
        allowTeacherBlockedViolation: false,
        allowMaxPerDayViolation: false,
        allowMaxContinuousViolation: false,
        overrides: [item],
        restarts: 2,
        seed: seed + 11,
        deadline,
      },
    );
    evaluated.push({ combo: [item], unplaced: pass.unplaced.length });
  }

  const bestSingle = [...evaluated].sort((a, b) => a.unplaced - b.unplaced)[0];
  if (!bestSingle || bestSingle.unplaced > 0) {
    const topPool = pool.slice(0, 16);
    for (let i = 0; i < topPool.length; i++) {
      for (let j = i + 1; j < topPool.length; j++) {
        if (Date.now() > deadline) break;
        const combo = [topPool[i], topPool[j]];
        const pass = runPlacementPass(
          institution,
          lockedSlots,
          sessions,
          classById,
          teacherById,
          {
            allowOffDayViolation: false,
            allowReservedViolation: false,
            allowTeacherBlockedViolation: false,
            allowMaxPerDayViolation: false,
            allowMaxContinuousViolation: false,
            overrides: combo,
            restarts: 1,
            seed: seed + 29,
            deadline,
          },
        );
        evaluated.push({ combo, unplaced: pass.unplaced.length });
      }
    }
  }

  const bestTwo = [...evaluated].sort((a, b) => a.unplaced - b.unplaced)[0];
  if (!bestTwo || bestTwo.unplaced > 0) {
    const topPool = pool.slice(0, 10);
    for (let i = 0; i < topPool.length; i++) {
      for (let j = i + 1; j < topPool.length; j++) {
        for (let k = j + 1; k < topPool.length; k++) {
          if (Date.now() > deadline) break;
          const combo = [topPool[i], topPool[j], topPool[k]];
          const pass = runPlacementPass(
            institution,
            lockedSlots,
            sessions,
            classById,
            teacherById,
            {
              allowOffDayViolation: false,
              allowReservedViolation: false,
              allowTeacherBlockedViolation: false,
              allowMaxPerDayViolation: false,
              allowMaxContinuousViolation: false,
              overrides: combo,
              restarts: 1,
              seed: seed + 47,
              deadline,
            },
          );
          evaluated.push({ combo, unplaced: pass.unplaced.length });
        }
      }
    }
  }

  evaluated.sort(
    (a, b) => a.unplaced - b.unplaced || a.combo.length - b.combo.length,
  );

  const winners = evaluated.filter((e) => e.unplaced < baselineUnplaced).slice(0, 5);
  const errorCount = baselineUnplaced;

  if (winners.length === 0) {
    return {
      errorCount,
      bestSummary: `ആകെ ${errorCount} എറർ (Off-days മാറ്റാതെ Concession നീക്കിയിട്ടും കുറയ്ക്കാൻ കഴിഞ്ഞില്ല).`,
      lines: [
        `ആകെ എറർ എണ്ണം: ${errorCount} unplaced period(s).`,
        'Off-days മാറ്റാത്തതിനാൽ നിലവിലെ concessions നീക്കിയിട്ടും പൂർണ്ണ പരിഹാരം ലഭിച്ചില്ല.',
      ],
    };
  }

  const lines = winners.map((w, idx) => {
    const removed = w.combo.map((c) => c.label).join(' + ');
    const statusText =
      w.unplaced === 0
        ? '0 എറർ (പൂർണ്ണമായി പരിഹരിക്കാം)'
        : `${w.unplaced} എറർ ആയി കുറയും`;
    return `Option ${idx + 1} (${w.combo.length} concession നീക്കം): ${removed} => ${statusText}`;
  });

  return {
    errorCount,
    bestSummary: lines[0],
    lines: [`ആകെ എറർ എണ്ണം: ${errorCount} unplaced period(s).`, ...lines],
  };
}

function solveTimetable(
  institution: Institution,
  lockedSlots: TimetableSlot[],
  strictMode: boolean,
  flexibleMode: boolean,
  seed: number,
  maxMs: number,
): { result?: SolveResult; errorMessage?: string; details?: string[] } {
  const deadline = Date.now() + maxMs;
  const { sessions, classById, teacherById } = buildSessions(institution);
  const allKeys = getAllSlotKeys(institution);

  self.postMessage({
    type: 'progress',
    placedSessions: 0,
    totalSessions: sessions.length,
    phase: strictMode
      ? 'Hard Mode Check'
      : flexibleMode
        ? 'Soft Mode Solver'
        : 'Standard Solver',
    message: 'Analyzing constraints and placing sessions...',
  });

  if (strictMode) {
    const hardPass = runPlacementPass(
      institution,
      lockedSlots,
      sessions,
      classById,
      teacherById,
      {
        allowOffDayViolation: false,
        allowReservedViolation: false,
        allowTeacherBlockedViolation: false,
        allowMaxPerDayViolation: false,
        allowMaxContinuousViolation: false,
        overrides: [],
        restarts: 10,
        seed,
        deadline: Date.now() + Math.floor(maxMs * 0.55),
      },
    );

    if (hardPass.unplaced.length > 0) {
      const plan = buildExactConcessionPlan(
        institution,
        lockedSlots,
        sessions,
        classById,
        teacherById,
        hardPass.unplaced.length,
        seed,
        deadline,
      );
      return {
        errorMessage: `Hard Mode (${plan.errorCount} എറർ): ${plan.bestSummary}`,
        details: plan.lines,
      };
    }

    return {
      result: {
        slots: hardPass.placed as unknown as TimetableSlot[],
        unassignedCount: 0,
        totalSlots: allKeys.length,
        score: hardPass.placed.length,
      } as unknown as SolveResult,
    };
  }

  if (flexibleMode) {
    const softPass = runPlacementPass(
      institution,
      lockedSlots,
      sessions,
      classById,
      teacherById,
      {
        allowOffDayViolation: true,
        allowReservedViolation: true,
        allowTeacherBlockedViolation: true,
        allowMaxPerDayViolation: true,
        allowMaxContinuousViolation: true,
        overrides: [],
        restarts: 16,
        seed,
        deadline,
      },
    );

    return {
      result: {
        slots: softPass.placed as unknown as TimetableSlot[],
        unassignedCount: softPass.unplaced.length,
        totalSlots: allKeys.length,
        score: softPass.placed.length,
        violations: softPass.violations.slice(0, 40),
      } as unknown as SolveResult,
    };
  }

  const normalPass = runPlacementPass(
    institution,
    lockedSlots,
    sessions,
    classById,
    teacherById,
    {
      allowOffDayViolation: false,
      allowReservedViolation: false,
      allowTeacherBlockedViolation: false,
      allowMaxPerDayViolation: false,
      allowMaxContinuousViolation: false,
      overrides: [],
      restarts: 10,
      seed,
      deadline: Date.now() + Math.floor(maxMs * 0.55),
    },
  );

  if (normalPass.unplaced.length > 0) {
    const plan = buildExactConcessionPlan(
      institution,
      lockedSlots,
      sessions,
      classById,
      teacherById,
      normalPass.unplaced.length,
      seed,
      deadline,
    );
    return {
      errorMessage: `ആകെ ${plan.errorCount} എറർ: ${plan.bestSummary}`,
      details: plan.lines,
    };
  }

  return {
    result: {
      slots: normalPass.placed as unknown as TimetableSlot[],
      unassignedCount: 0,
      totalSlots: allKeys.length,
      score: normalPass.placed.length,
    } as unknown as SolveResult,
  };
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
    const maxMs =
      typeof msg.options?.maxMs === 'number' ? msg.options.maxMs : 7000;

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
