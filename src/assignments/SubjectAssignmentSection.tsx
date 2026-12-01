import React, { useMemo, useState } from "react";
import type { ClassGroup, Subject, Teacher } from "../types/timetable";
import { formatSubjectWithPeriods, getSubjectPeriodCount, getUnassignedSubjects, type SubjectAssignmentEntry } from "./subjectAssignmentRules";

interface Props { teachers: Teacher[]; classes: ClassGroup[]; subjects: Subject[]; assignments: SubjectAssignmentEntry[]; onChangeAssignments: (next: SubjectAssignmentEntry[]) => void; validationMessage?: string; }

export default function SubjectAssignmentSection({ teachers, classes, subjects, assignments, onChangeAssignments, validationMessage }: Props): React.ReactElement {
  const [tId, setTId] = useState<string>(teachers[0]?.id ?? "");
  const [cId, setCId] = useState<string>(classes[0]?.id ?? "");
  const [sId, setSId] = useState<string>(subjects[0]?.id ?? "");
  const [pCount, setPCount] = useState<number>(subjects[0] ? getSubjectPeriodCount(subjects[0]) : 1);
  const aT = teachers.some((t) => t.id === tId) ? tId : teachers[0]?.id ?? "";
  const aC = classes.some((c) => c.id === cId) ? cId : classes[0]?.id ?? "";
  const aS = subjects.some((s) => s.id === sId) ? sId : subjects[0]?.id ?? "";
  const missing = useMemo(() => getUnassignedSubjects(classes, subjects, assignments), [classes, subjects, assignments]);
  const onSubj = (id: string) => { setSId(id); const f = subjects.find((s) => s.id === id); if (f) setPCount(getSubjectPeriodCount(f)); };
  const onAdd = (e: React.FormEvent) => { e.preventDefault(); if (!aT || !aC || !aS) return; const n = Math.max(1, Math.floor(Number(pCount) || 1)); const rest = assignments.filter((a) => !(a.classId === aC && a.subjectId === aS)); onChangeAssignments([...rest, { id: aT + "__" + aC + "__" + aS, teacherId: aT, classId: aC, subjectId: aS, periodsPerWeek: n }]); };
  const onT = (e: React.ChangeEvent<HTMLSelectElement>) => setTId(e.target.value);
  const onC = (e: React.ChangeEvent<HTMLSelectElement>) => setCId(e.target.value);
  const onS = (e: React.ChangeEvent<HTMLSelectElement>) => onSubj(e.target.value);
  const onP = (e: React.ChangeEvent<HTMLInputElement>) => setPCount(Math.max(1, Number(e.target.value) || 1));
  return React.createElement("div", { className: "assignment-section" },
  );
}
