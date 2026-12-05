export type CandidateInput = {
  applicationId: string;
  submittedAt: string;
  preferences: string[];
  needsGroundFloor: boolean;
  needsScribe: boolean;
};

export type CentreInput = {
  id: string;
  districtId: string;
  seats: number;
  groundFloorSeats: number;
  scribeSlots: number;
};

export type ShiftInput = {
  id: string;
  startsAt: string;
};

export type Assignment = {
  applicationId: string;
  centreId: string;
  shiftId: string;
  seatNo: number;
  groundFloor: boolean;
  scribe: boolean;
};

type Occupancy = {
  total: number;
  ground: number;
  regular: number;
  scribe: number;
  usedSeats: Set<number>;
};

function compareCandidates(a: CandidateInput, b: CandidateInput): number {
  const byTime = a.submittedAt.localeCompare(b.submittedAt);
  if (byTime !== 0) return byTime;
  return a.applicationId.localeCompare(b.applicationId);
}

function emptyOccupancy(): Occupancy {
  return { total: 0, ground: 0, regular: 0, scribe: 0, usedSeats: new Set() };
}

function regularCapacity(centre: CentreInput): number {
  return centre.seats - centre.groundFloorSeats;
}

function fits(occ: Occupancy, centre: CentreInput, needsGroundFloor: boolean, needsScribe: boolean): boolean {
  if (occ.total >= centre.seats) return false;
  if (needsGroundFloor && occ.ground >= centre.groundFloorSeats) return false;
  if (!needsGroundFloor && occ.regular >= regularCapacity(centre)) return false;
  if (needsScribe && occ.scribe >= centre.scribeSlots) return false;
  return true;
}

function nextSeat(occ: Occupancy, centre: CentreInput, needsGroundFloor: boolean): number {
  if (needsGroundFloor) {
    for (let seat = 1; seat <= centre.groundFloorSeats; seat += 1) {
      if (!occ.usedSeats.has(seat)) return seat;
    }
  } else {
    for (let seat = centre.groundFloorSeats + 1; seat <= centre.seats; seat += 1) {
      if (!occ.usedSeats.has(seat)) return seat;
    }
  }
  throw new Error(`no seat left at centre ${centre.id}`);
}

function keyOf(centreId: string, shiftId: string): string {
  return `${centreId}|${shiftId}`;
}

/**
 * Ground-floor seats are reserved for candidates who need them.
 * A scribe uses a slot and does not take another candidate's seat.
 * Candidates are seated by district preference, then earlier application time,
 * then application id. Centre ids and shift ids break remaining ties.
 */
export function allocate(
  candidates: CandidateInput[],
  centres: CentreInput[],
  shifts: ShiftInput[],
): { assignments: Assignment[]; unallocated: string[] } {
  return allocateWithOccupancy(candidates, centres, shifts, new Map());
}

export function allocateWithOccupancy(
  candidates: CandidateInput[],
  centres: CentreInput[],
  shifts: ShiftInput[],
  preset: Map<string, Occupancy>,
): { assignments: Assignment[]; unallocated: string[] } {
  const occupancy = new Map<string, Occupancy>();
  for (const [key, value] of preset) {
    occupancy.set(key, {
      total: value.total,
      ground: value.ground,
      regular: value.regular,
      scribe: value.scribe,
      usedSeats: new Set(value.usedSeats),
    });
  }

  const orderedCandidates = [...candidates].sort(compareCandidates);
  const orderedShifts = [...shifts].sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  const centresByDistrict = new Map<string, CentreInput[]>();
  for (const centre of [...centres].sort((a, b) => a.id.localeCompare(b.id))) {
    const list = centresByDistrict.get(centre.districtId) ?? [];
    list.push(centre);
    centresByDistrict.set(centre.districtId, list);
  }

  const assignments: Assignment[] = [];
  const unallocated: string[] = [];

  const occFor = (centreId: string, shiftId: string): Occupancy => {
    const key = keyOf(centreId, shiftId);
    let occ = occupancy.get(key);
    if (!occ) {
      occ = emptyOccupancy();
      occupancy.set(key, occ);
    }
    return occ;
  };

  for (const candidate of orderedCandidates) {
    let placed = false;
    for (const districtId of candidate.preferences) {
      const districtCentres = centresByDistrict.get(districtId) ?? [];
      for (const centre of districtCentres) {
        let chosen: { shift: ShiftInput; occ: Occupancy } | undefined;
        for (const shift of orderedShifts) {
          const occ = occFor(centre.id, shift.id);
          if (!fits(occ, centre, candidate.needsGroundFloor, candidate.needsScribe)) continue;
          if (!chosen || occ.total < chosen.occ.total || (occ.total === chosen.occ.total && shift.id.localeCompare(chosen.shift.id) < 0)) {
            chosen = { shift, occ };
          }
        }
        if (!chosen) continue;
        const seatNo = nextSeat(chosen.occ, centre, candidate.needsGroundFloor);
        chosen.occ.total += 1;
        chosen.occ.usedSeats.add(seatNo);
        if (candidate.needsGroundFloor) chosen.occ.ground += 1;
        else chosen.occ.regular += 1;
        if (candidate.needsScribe) chosen.occ.scribe += 1;
        assignments.push({
          applicationId: candidate.applicationId,
          centreId: centre.id,
          shiftId: chosen.shift.id,
          seatNo,
          groundFloor: candidate.needsGroundFloor,
          scribe: candidate.needsScribe,
        });
        placed = true;
        break;
      }
      if (placed) break;
    }
    if (!placed) unallocated.push(candidate.applicationId);
  }

  assignments.sort((a, b) => a.applicationId.localeCompare(b.applicationId));
  return { assignments, unallocated };
}

export function occupancyFrom(assignments: Assignment[], centres: CentreInput[]): Map<string, Occupancy> {
  const centresById = new Map(centres.map((centre) => [centre.id, centre]));
  const map = new Map<string, Occupancy>();
  for (const assignment of assignments) {
    const centre = centresById.get(assignment.centreId);
    if (!centre) continue;
    const key = keyOf(assignment.centreId, assignment.shiftId);
    const occ = map.get(key) ?? emptyOccupancy();
    occ.total += 1;
    occ.usedSeats.add(assignment.seatNo);
    if (assignment.groundFloor) occ.ground += 1;
    else occ.regular += 1;
    if (assignment.scribe) occ.scribe += 1;
    map.set(key, occ);
  }
  return map;
}

/**
 * A cancelled centre releases only the people who sat there.
 * Everyone else's seat number stays the same.
 */
export function reallocateAfterCancellation(input: {
  candidates: CandidateInput[];
  centres: CentreInput[];
  shifts: ShiftInput[];
  previous: Assignment[];
  cancelledCentreId: string;
}): { assignments: Assignment[]; moved: string[]; unallocated: string[] } {
  const stay = input.previous.filter((assignment) => assignment.centreId !== input.cancelledCentreId);
  const moved = input.previous
    .filter((assignment) => assignment.centreId === input.cancelledCentreId)
    .map((assignment) => assignment.applicationId)
    .sort();
  const movedSet = new Set(moved);
  const remainingCentres = input.centres.filter((centre) => centre.id !== input.cancelledCentreId);
  const movedCandidates = input.candidates.filter((candidate) => movedSet.has(candidate.applicationId));
  const preset = occupancyFrom(stay, remainingCentres);
  const placed = allocateWithOccupancy(movedCandidates, remainingCentres, input.shifts, preset);
  const assignments = [...stay, ...placed.assignments].sort((a, b) => a.applicationId.localeCompare(b.applicationId));
  return { assignments, moved, unallocated: placed.unallocated };
}

export function allocationViolations(input: {
  candidates: CandidateInput[];
  centres: CentreInput[];
  shifts: ShiftInput[];
  assignments: Assignment[];
  requireComplete?: boolean;
}): string[] {
  const violations: string[] = [];
  const centreById = new Map(input.centres.map((centre) => [centre.id, centre]));
  const candidateById = new Map(input.candidates.map((candidate) => [candidate.applicationId, candidate]));
  const seen = new Map<string, Assignment>();
  const buckets = new Map<string, Assignment[]>();

  for (const assignment of input.assignments) {
    if (seen.has(assignment.applicationId)) {
      violations.push(`candidate ${assignment.applicationId} holds more than one seat`);
    }
    seen.set(assignment.applicationId, assignment);
    const centre = centreById.get(assignment.centreId);
    if (!centre) {
      violations.push(`unknown centre ${assignment.centreId}`);
      continue;
    }
    if (assignment.seatNo < 1 || assignment.seatNo > centre.seats) {
      violations.push(`seat ${assignment.seatNo} out of range at ${assignment.centreId}`);
    }
    const ground = assignment.seatNo <= centre.groundFloorSeats;
    if (ground !== assignment.groundFloor) {
      violations.push(`seat ${assignment.seatNo} ground-floor flag mismatch at ${assignment.centreId}`);
    }
    const candidate = candidateById.get(assignment.applicationId);
    if (candidate) {
      if (candidate.needsGroundFloor !== assignment.groundFloor) {
        violations.push(`accessibility not met for ${assignment.applicationId}`);
      }
      if (candidate.needsScribe !== assignment.scribe) {
        violations.push(`scribe flag mismatch for ${assignment.applicationId}`);
      }
    }
    const key = keyOf(assignment.centreId, assignment.shiftId);
    const list = buckets.get(key) ?? [];
    list.push(assignment);
    buckets.set(key, list);
  }

  for (const [key, list] of buckets) {
    const [centreId] = key.split('|');
    const centre = centreById.get(centreId);
    if (!centre) continue;
    if (list.length > centre.seats) violations.push(`${key} overfilled ${list.length}/${centre.seats}`);
    const ground = list.filter((item) => item.groundFloor).length;
    if (ground > centre.groundFloorSeats) violations.push(`${key} ground floor overfilled`);
    const scribes = list.filter((item) => item.scribe).length;
    if (scribes > centre.scribeSlots) violations.push(`${key} scribe slots overfilled`);
    const seats = new Set(list.map((item) => item.seatNo));
    if (seats.size !== list.length) violations.push(`${key} has duplicate seat numbers`);
  }

  if (input.requireComplete) {
    for (const candidate of input.candidates) {
      if (!seen.has(candidate.applicationId)) {
        violations.push(`candidate ${candidate.applicationId} has no seat`);
      }
    }
  }

  return violations;
}

export function sameAssignments(left: Assignment[], right: Assignment[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
