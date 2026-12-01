import type { ClassGroup, Institution, Subject, Teacher } from "../types/timetable";

export interface SubjectAssignmentEntry {
  id: string;
  teacherId: string;
  classId: string;
  subjectId: string;
  periodsPerWeek: number;
}
export function readSubjectAssignments(inst: Institution): SubjectAssignmentEntry[] {
  const raw = (inst.config as unknown as Record<string, unknown>).subjectAssignments;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is SubjectAssignmentEntry => Boolean(x && typeof x === "object" && typeof (x as SubjectAssignmentEntry).id === "string" && typeof (x as SubjectAssignmentEntry).teacherId === "string" && typeof (x as SubjectAssignmentEntry).classId === "string" && typeof (x as SubjectAssignmentEntry).subjectId === "string" && typeof (x as SubjectAssignmentEntry).periodsPerWeek === "number" && (x as SubjectAssignmentEntry).periodsPerWeek > 0));
}
export function writeSubjectAssignments(inst: Institution, assignments: SubjectAssignmentEntry[]): Institution {
  return { ...inst, config: { ...inst.config, subjectAssignments: assignments } as Institution["config"] };
}
export function getSubjectPeriodCount(subject: Subject): number {
  const r = subject as unknown as Record<string, unknown>;
  for (const v of [r.periodsPerWeek, r.weeklyPeriods, r.periods, r.count]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.floor(v);
  }
  return 1;
}
export function formatSubjectWithPeriods(subject: Subject, customPeriods?: number): string {
  const n = typeof customPeriods === "number" && customPeriods > 0 ? customPeriods : getSubjectPeriodCount(subject);
  return subject.name + " (" + n + " " + (n === 1 ? "period" : "periods") + ")";
}
export function getUnassignedSubjects(classes: ClassGroup[], subjects: Subject[], assignments: SubjectAssignmentEntry[]): { classGroup: ClassGroup; subject: Subject }[] {
  if (subjects.length === 0) return [];
  const targets = classes.length > 0 ? classes : [{ id: "__ALL__", name: "All Classes" } as ClassGroup];
  const out: { classGroup: ClassGroup; subject: Subject }[] = [];
  for (const c of targets) { for (const s of subjects) { if (!assignments.some((a) => a.subjectId === s.id && (c.id === "__ALL__" || a.classId === c.id))) out.push({ classGroup: c, subject: s }); } }
  return out;
}
export function validateAssignmentsBeforeGenerate(teachers: Teacher[], classes: ClassGroup[], subjects: Subject[], assignments: SubjectAssignmentEntry[]): { valid: boolean; message: string } {
  if (subjects.length === 0) return { valid: false, message: "Add at least one subject and assign it to a teacher before generating." };
  if (teachers.length === 0) return { valid: false, message: "Add at least one teacher and assign every subject before generating." };
  const m = getUnassignedSubjects(classes, subjects, assignments);
  if (m.length > 0) { const list = m.slice(0, 3).map((x) => x.subject.name + " (" + x.classGroup.name + ")").join(", "); return { valid: false, message: "Assign every subject to a teacher first (missing: " + list + (m.length > 3 ? ", ..." : "") + ")." }; }
  return { valid: true, message: "" };
}