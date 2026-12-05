export const EXAM_FEE_PAISE = 50_000;
export const OBJECTION_FEE_PAISE = 10_000;

export type PaymentStatus = 'pending' | 'captured' | 'waived' | 'needs_review';
export type GatewayView = 'success' | 'failed' | 'pending' | 'unknown';

/**
 * One applicant is charged only after the gateway agrees with itself.
 * A late or repeated success is a duplicate. Success and failure together
 * are held for review and are not charged.
 */
export function decidePayment(input: {
  current: PaymentStatus;
  callback?: GatewayView | null;
  query?: GatewayView | null;
}): { status: PaymentStatus; capture: boolean; duplicate: boolean; reason: string } {
  if (input.current === 'captured') {
    return { status: 'captured', capture: false, duplicate: true, reason: 'already_captured' };
  }
  if (input.current === 'waived') {
    return { status: 'waived', capture: false, duplicate: false, reason: 'waived' };
  }
  if (input.current === 'needs_review') {
    return { status: 'needs_review', capture: false, duplicate: false, reason: 'held' };
  }

  const signals = [input.callback, input.query].filter(
    (signal): signal is GatewayView => !!signal && signal !== 'unknown' && signal !== 'pending',
  );
  const sawSuccess = signals.includes('success');
  const sawFailed = signals.includes('failed');
  if (sawSuccess && sawFailed) {
    return { status: 'needs_review', capture: false, duplicate: false, reason: 'gateway_disagreement' };
  }
  if (sawSuccess) {
    return { status: 'captured', capture: true, duplicate: false, reason: 'confirmed' };
  }
  return { status: 'pending', capture: false, duplicate: false, reason: 'not_confirmed' };
}

export function decideRefund(input: { paid: boolean; alreadyRefunded: boolean }): {
  refund: boolean;
  duplicate: boolean;
  reason: string;
} {
  if (input.alreadyRefunded) {
    return { refund: false, duplicate: true, reason: 'already_refunded' };
  }
  if (!input.paid) {
    return { refund: false, duplicate: false, reason: 'not_paid' };
  }
  return { refund: true, duplicate: false, reason: 'upheld' };
}
