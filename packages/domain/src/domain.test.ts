import { describe, expect, it } from 'vitest';
import {
  allocate,
  allocationViolations,
  reallocateAfterCancellation,
  sameAssignments,
  type Assignment,
  type CandidateInput,
  type CentreInput,
  type ShiftInput,
} from './allocation';
import { decidePayment, decideRefund, examFee } from './payment';
import { compareMerit, explainScoreChange, normaliseExam, reviseKey, scoreSheet } from './scoring';

const shifts: ShiftInput[] = [
  { id: 's1', startsAt: '2026-04-01T09:00:00.000Z' },
  { id: 's2', startsAt: '2026-04-01T14:00:00.000Z' },
];

const centres: CentreInput[] = [
  { id: 'c1', districtId: 'd1', seats: 2, groundFloorSeats: 1, scribeSlots: 1 },
  { id: 'c2', districtId: 'd1', seats: 2, groundFloorSeats: 0, scribeSlots: 0 },
  { id: 'c3', districtId: 'd2', seats: 2, groundFloorSeats: 1, scribeSlots: 1 },
];

function candidate(
  applicationId: string,
  minute: number,
  preferences: string[],
  needs: { ground?: boolean; scribe?: boolean } = {},
): CandidateInput {
  return {
    applicationId,
    submittedAt: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
    preferences,
    needsGroundFloor: Boolean(needs.ground || needs.scribe),
    needsScribe: Boolean(needs.scribe),
  };
}

describe('payments', () => {
  it('charges once when the callback is repeated an hour late', () => {
    const first = decidePayment({ current: 'pending', callback: 'success' });
    expect(first).toMatchObject({ capture: true, status: 'captured' });
    const late = decidePayment({ current: 'captured', callback: 'success', query: 'success' });
    expect(late).toMatchObject({ capture: false, duplicate: true, status: 'captured' });
  });

  it('does not charge when the callback and the status query disagree', () => {
    const decision = decidePayment({ current: 'pending', callback: 'success', query: 'failed' });
    expect(decision).toMatchObject({ capture: false, status: 'needs_review', reason: 'gateway_disagreement' });
  });

  it('keeps a captured fee captured if a later query disagrees', () => {
    const decision = decidePayment({ current: 'captured', callback: 'success', query: 'failed' });
    expect(decision.capture).toBe(false);
    expect(decision.status).toBe('captured');
  });

  it('waives the fee for disability, SC or ST, women, or income at or below ₹2,50,000', () => {
    expect(examFee({ gender: 'male', category: 'general', disability: 'none', annualIncome: 400_000 })).toMatchObject({
      waived: false,
      amountPaise: 50_000,
      reasons: [],
    });
    expect(examFee({ gender: 'female', category: 'general', disability: 'none', annualIncome: 400_000 }).waived).toBe(true);
    expect(examFee({ gender: 'male', category: 'sc', disability: 'none', annualIncome: 400_000 }).waived).toBe(true);
    expect(examFee({ gender: 'male', category: 'general', disability: 'scribe', annualIncome: 400_000 }).waived).toBe(true);
    expect(examFee({ gender: 'male', category: 'general', disability: 'none', annualIncome: 250_000 }).amountPaise).toBe(0);
  });

  it('refunds an upheld objection exactly once', () => {
    expect(decideRefund({ paid: true, alreadyRefunded: false }).refund).toBe(true);
    expect(decideRefund({ paid: true, alreadyRefunded: true })).toMatchObject({ refund: false, duplicate: true });
    expect(decideRefund({ paid: false, alreadyRefunded: false }).refund).toBe(false);
  });
});

describe('allocation', () => {
  const people = [
    candidate('a1', 1, ['d1']),
    candidate('a2', 2, ['d1'], { scribe: true }),
    candidate('a3', 3, ['d1', 'd2']),
    candidate('a4', 4, ['d2'], { ground: true }),
    candidate('a5', 5, ['d1']),
  ];

  it('meets capacity, accessibility, and repeatability', () => {
    const first = allocate(people, centres, shifts);
    const second = allocate(people, centres, shifts);
    expect(sameAssignments(first.assignments, second.assignments)).toBe(true);
    expect(first.unallocated).toEqual([]);
    expect(allocationViolations({
      candidates: people,
      centres,
      shifts,
      assignments: first.assignments,
      requireComplete: true,
    })).toEqual([]);
    const byId = new Map(first.assignments.map((row) => [row.applicationId, row]));
    expect(byId.get('a2')).toMatchObject({ groundFloor: true, scribe: true });
    expect(byId.get('a4')).toMatchObject({ centreId: 'c3', groundFloor: true });
    expect(byId.get('a1')?.seatNo).not.toBeLessThanOrEqual(1);
  });

  it('does not move candidates who can stay when a centre cancels', () => {
    const first = allocate(people, centres, shifts);
    const cancelled = 'c1';
    const displaced = new Set(first.assignments.filter((row) => row.centreId === cancelled).map((row) => row.applicationId));
    const again = reallocateAfterCancellation({
      candidates: people,
      centres,
      shifts,
      previous: first.assignments,
      cancelledCentreId: cancelled,
    });
    for (const before of first.assignments) {
      if (before.centreId === cancelled) continue;
      const after = again.assignments.find((row) => row.applicationId === before.applicationId);
      expect(after).toEqual(before);
    }
    expect(again.moved.every((id) => displaced.has(id))).toBe(true);
    const openCentres = centres.filter((centre) => centre.id !== cancelled);
    expect(allocationViolations({
      candidates: people.filter((person) => again.assignments.some((row) => row.applicationId === person.applicationId)),
      centres: openCentres,
      shifts,
      assignments: again.assignments,
    })).toEqual([]);
  });

  it('holds invariants across random sequences of actions', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const random = mulberry32(seed);
      let peopleNow: CandidateInput[] = [];
      let centreNow: CentreInput[] = [
        { id: 'c1', districtId: 'd1', seats: 30, groundFloorSeats: 8, scribeSlots: 4 },
        { id: 'c2', districtId: 'd2', seats: 30, groundFloorSeats: 8, scribeSlots: 4 },
      ];
      let previous: Assignment[] = [];
      for (let step = 0; step < 12; step += 1) {
        const roll = random();
        if (roll < 0.7) {
          const n = peopleNow.length + 1;
          const scribe = random() < 0.1;
          peopleNow = [
            ...peopleNow,
            candidate(`p${n}`, n, random() < 0.5 ? ['d1', 'd2'] : ['d2', 'd1'], {
              ground: scribe || random() < 0.15,
              scribe,
            }),
          ];
          const result = allocate(peopleNow, centreNow, shifts);
          previous = result.assignments;
        } else if (previous.length > 0) {
          const cancelId = random() < 0.5 ? 'c1' : 'c2';
          const moved = reallocateAfterCancellation({
            candidates: peopleNow,
            centres: centreNow,
            shifts,
            previous,
            cancelledCentreId: cancelId,
          });
          const untouched = previous.filter((row) => row.centreId !== cancelId);
          for (const row of untouched) {
            expect(moved.assignments.find((item) => item.applicationId === row.applicationId)).toEqual(row);
          }
          previous = moved.assignments;
          centreNow = centreNow.filter((centre) => centre.id !== cancelId);
          if (centreNow.length === 0) break;
        }
        const violations = allocationViolations({
          candidates: peopleNow,
          centres: centreNow,
          shifts,
          assignments: previous,
        });
        expect(violations).toEqual([]);
        const repeat = allocate(peopleNow, centreNow, shifts);
        expect(sameAssignments(repeat.assignments, allocate(peopleNow, centreNow, shifts).assignments)).toBe(true);
      }
    }
  });
});

describe('scoring and normalisation', () => {
  const key = [
    { no: 1, correct: ['A'], dropped: false },
    { no: 2, correct: ['B', 'C'], dropped: false },
    { no: 3, correct: ['D'], dropped: false },
    { no: 4, correct: ['A'], dropped: false },
  ];

  it('scores correct, multi-correct, wrong, blank, and dropped questions in quarter points', () => {
    const scored = scoreSheet(['A', 'C', 'A', null], key);
    expect(scored.rawQuarters).toBe(4 + 4 - 1);
    expect(scored.wrongCount).toBe(1);
    const dropped = reviseKey(key, [{ no: 4, drop: true }]);
    const afterDrop = scoreSheet(['A', 'C', 'A', null], dropped);
    expect(afterDrop.details.find((detail) => detail.no === 4)?.quarters).toBe(4);
    expect(afterDrop.rawQuarters).toBe(scored.rawQuarters + 4);
  });

  it('explains a revised key that changes answers and drops a question', () => {
    const before = scoreSheet(['A', 'B', 'D', 'A'], key);
    const revised = reviseKey(key, [
      { no: 1, correct: ['B'] },
      { no: 2, correct: ['D'] },
      { no: 3, correct: ['A'] },
      { no: 4, drop: true },
    ]);
    const after = scoreSheet(['A', 'B', 'D', 'A'], revised);
    const changes = explainScoreChange(before.details, after.details);
    expect(changes.map((change) => change.no).sort()).toEqual([1, 2, 3, 4]);
    expect(changes.find((change) => change.no === 4)?.text).toContain('dropped');
    expect(after.rawQuarters - before.rawQuarters).toBe(changes.reduce((sum, change) => sum + change.deltaQuarters, 0));
  });

  it('normalises with the published formula and rounds half-up', () => {
    const rows = [
      { id: 'a', shiftId: 's1', rawQuarters: 40 },
      { id: 'b', shiftId: 's1', rawQuarters: 80 },
      { id: 'c', shiftId: 's2', rawQuarters: 120 },
      { id: 'd', shiftId: 's2', rawQuarters: 200 },
    ];
    const norm = normaliseExam(rows);
    expect(norm.byId.a).toBe('12.71');
    expect(norm.byId.b).toBe('42.29');
    expect(norm.byId.c).toBe('12.71');
    expect(norm.byId.d).toBe('42.29');
    const flat = normaliseExam([
      { id: 'a', shiftId: 's1', rawQuarters: 8 },
      { id: 'b', shiftId: 's1', rawQuarters: 8 },
    ]);
    expect(flat.byId.a).toBe('2.00');
    expect(flat.byId.b).toBe('2.00');
  });

  it('breaks merit ties by fewer wrong answers, then earlier date of birth', () => {
    const ranked = [
      { applicationId: 'late', normalised: '10.00', wrongCount: 1, dob: '2000-02-01' },
      { applicationId: 'clean', normalised: '10.00', wrongCount: 0, dob: '2000-05-01' },
      { applicationId: 'older', normalised: '10.00', wrongCount: 1, dob: '1999-01-01' },
      { applicationId: 'top', normalised: '11.00', wrongCount: 4, dob: '2001-01-01' },
    ].sort(compareMerit);
    expect(ranked.map((row) => row.applicationId)).toEqual(['top', 'clean', 'older', 'late']);
  });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
