import Decimal from 'decimal.js';

export type QuestionKey = {
  no: number;
  correct: string[];
  dropped: boolean;
};

export type ScoreDetail = {
  no: number;
  yourAnswer: string | null;
  outcome: 'correct' | 'wrong' | 'blank' | 'dropped';
  quarters: number;
};

export type KeyChange = {
  no: number;
  correct?: string[];
  drop?: boolean;
};

export function reviseKey(questions: QuestionKey[], changes: KeyChange[]): QuestionKey[] {
  const map = new Map(questions.map((question) => [question.no, { ...question, correct: [...question.correct] }]));
  for (const change of changes) {
    const question = map.get(change.no);
    if (!question) throw new Error(`unknown question ${change.no}`);
    if (change.drop) {
      question.dropped = true;
      question.correct = [];
      continue;
    }
    if (change.correct) {
      question.dropped = false;
      question.correct = [...change.correct];
    }
  }
  return [...map.values()].sort((a, b) => a.no - b.no);
}

/**
 * Marks are stored in quarter-points so +1 and −0.25 stay exact.
 * A dropped question awards +1 to every sheet. Any listed correct option scores.
 */
export function scoreSheet(answers: (string | null)[], questions: QuestionKey[]): {
  rawQuarters: number;
  wrongCount: number;
  details: ScoreDetail[];
} {
  const ordered = [...questions].sort((a, b) => a.no - b.no);
  if (answers.length !== ordered.length) {
    throw new Error(`answer length ${answers.length} does not match key length ${ordered.length}`);
  }
  let rawQuarters = 0;
  let wrongCount = 0;
  const details: ScoreDetail[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const question = ordered[index];
    const rawAnswer = answers[index];
    const yourAnswer = rawAnswer == null || rawAnswer === '' ? null : rawAnswer;
    if (question.dropped) {
      rawQuarters += 4;
      details.push({ no: question.no, yourAnswer, outcome: 'dropped', quarters: 4 });
      continue;
    }
    if (yourAnswer == null) {
      details.push({ no: question.no, yourAnswer: null, outcome: 'blank', quarters: 0 });
      continue;
    }
    if (question.correct.includes(yourAnswer)) {
      rawQuarters += 4;
      details.push({ no: question.no, yourAnswer, outcome: 'correct', quarters: 4 });
      continue;
    }
    rawQuarters -= 1;
    wrongCount += 1;
    details.push({ no: question.no, yourAnswer, outcome: 'wrong', quarters: -1 });
  }
  return { rawQuarters, wrongCount, details };
}

export function quartersToRaw(quarters: number): string {
  return new Decimal(quarters).div(4).toFixed(2);
}

export type MarkChange = {
  no: number;
  before: ScoreDetail['outcome'];
  after: ScoreDetail['outcome'];
  deltaQuarters: number;
  text: string;
};

export function explainScoreChange(before: ScoreDetail[], after: ScoreDetail[]): MarkChange[] {
  const previous = new Map(before.map((detail) => [detail.no, detail]));
  const changes: MarkChange[] = [];
  for (const detail of after) {
    const prior = previous.get(detail.no);
    if (!prior) continue;
    if (prior.quarters === detail.quarters && prior.outcome === detail.outcome) continue;
    changes.push({
      no: detail.no,
      before: prior.outcome,
      after: detail.outcome,
      deltaQuarters: detail.quarters - prior.quarters,
      text: changeText(detail.no, prior.outcome, detail.outcome, detail.quarters - prior.quarters),
    });
  }
  return changes;
}

function changeText(no: number, before: string, after: string, delta: number): string {
  if (after === 'dropped') return `Question ${no} was dropped. Everyone receives +1.`;
  if (delta > 0) return `Question ${no} now matches the revised key (was ${before}).`;
  if (delta < 0) return `Question ${no} no longer matches the revised key (was ${before}).`;
  return `Question ${no} was reviewed.`;
}

export type RawScore = { id: string; shiftId: string; rawQuarters: number };

export type Normalisation = {
  overallMean: string;
  overallSd: string;
  shiftStats: Record<string, { mean: string; sd: string; count: number }>;
  byId: Record<string, string>;
};

function meanOf(values: Decimal[]): Decimal {
  return values.reduce((sum, value) => sum.plus(value), new Decimal(0)).div(values.length);
}

function populationSd(values: Decimal[], mean: Decimal): Decimal {
  const variance = values
    .reduce((sum, value) => sum.plus(value.minus(mean).pow(2)), new Decimal(0))
    .div(values.length);
  return variance.sqrt();
}

function round2(value: Decimal): string {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/**
 * Population standard deviation. A shift with zero spread treats z as 0,
 * so those candidates receive the overall mean. The published mark is the
 * formula result rounded half-up to 2 decimal places.
 */
export function normaliseExam(rows: RawScore[]): Normalisation {
  if (rows.length === 0) {
    return { overallMean: '0.00', overallSd: '0.00', shiftStats: {}, byId: {} };
  }
  const raws = rows.map((row) => new Decimal(row.rawQuarters).div(4));
  const overallMean = meanOf(raws);
  const overallSd = populationSd(raws, overallMean);
  const byShift = new Map<string, Decimal[]>();
  for (let index = 0; index < rows.length; index += 1) {
    const list = byShift.get(rows[index].shiftId) ?? [];
    list.push(raws[index]);
    byShift.set(rows[index].shiftId, list);
  }
  const shiftStats: Normalisation['shiftStats'] = {};
  const shiftMoments = new Map<string, { mean: Decimal; sd: Decimal }>();
  for (const [shiftId, values] of byShift) {
    const mean = meanOf(values);
    const sd = populationSd(values, mean);
    shiftMoments.set(shiftId, { mean, sd });
    shiftStats[shiftId] = { mean: mean.toFixed(8), sd: sd.toFixed(8), count: values.length };
  }
  const byId: Record<string, string> = {};
  for (let index = 0; index < rows.length; index += 1) {
    const moments = shiftMoments.get(rows[index].shiftId)!;
    const normalised = moments.sd.isZero()
      ? overallMean
      : raws[index].minus(moments.mean).div(moments.sd).mul(overallSd).plus(overallMean);
    byId[rows[index].id] = round2(normalised);
  }
  return {
    overallMean: overallMean.toFixed(8),
    overallSd: overallSd.toFixed(8),
    shiftStats,
    byId,
  };
}

export type MeritRow = {
  applicationId: string;
  normalised: string;
  wrongCount: number;
  dob: string;
};

export function compareMerit(a: MeritRow, b: MeritRow): number {
  const byMark = new Decimal(b.normalised).comparedTo(new Decimal(a.normalised));
  if (byMark !== 0) return byMark;
  if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
  if (a.dob !== b.dob) return a.dob < b.dob ? -1 : 1;
  return a.applicationId.localeCompare(b.applicationId);
}

export function isReadableImage(bytes: Buffer): boolean {
  if (bytes.length < 20) return false;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return png || jpeg;
}