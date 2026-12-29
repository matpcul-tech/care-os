import { normalizePhone } from '@/lib/phone';

export const TEXT_ALERT_CONSENT =
  'Text alerts tell you there is a new CareCircle alert. The text does not include health details. Message and data rates may apply. You can reply STOP to stop texts.';

export const TEXT_ALERT_STOPPED =
  'You replied STOP to text alerts. Reply START from that phone to turn texts back on. This switch cannot turn them back on.';

export const TEXT_ALERT_UNAVAILABLE =
  'Text alerts are not available yet.';

export const TEXT_ALERT_VIEWER =
  'Viewers see alerts in the app. Text alerts are for caregivers and admins.';

export const EMAIL_ALERT_HELP =
  'Email alerts tell you there is a new CareCircle alert. The email does not include health details.';

export function isMissingSchemaError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42703' || error.code === '42P01') return true;
  return /does not exist|undefined column|undefined table/i.test(error.message || '');
}

export function isViewerRole(role: string | null | undefined): boolean {
  return (role || '').trim().toLowerCase() === 'viewer';
}

export interface AlertSettingsInput {
  sms_opt_in?: unknown;
  email_opt_in?: unknown;
  member_phone?: unknown;
  sms_consent?: unknown;
  member_user_id?: unknown;
  member_id?: unknown;
  id?: unknown;
}

export interface CurrentAlertSettings {
  member_phone: string | null;
  sms_opt_in: boolean;
  email_opt_in: boolean;
  sms_stopped_at: string | null;
  care_role: string | null;
}

export interface ParsedAlertSettings {
  sms_opt_in: boolean;
  email_opt_in: boolean;
  member_phone: string | null;
}

export function parseAlertSettingsUpdate(
  body: AlertSettingsInput,
  current: CurrentAlertSettings,
  callerId: string,
): { ok: true; value: ParsedAlertSettings } | { ok: false; status: number; error: string } {
  const requestedUser = typeof body.member_user_id === 'string' ? body.member_user_id.trim() : '';
  if (requestedUser && requestedUser !== callerId) {
    return { ok: false, status: 403, error: 'You can change only your own alert settings.' };
  }

  if (isViewerRole(current.care_role)) {
    return { ok: false, status: 403, error: TEXT_ALERT_VIEWER };
  }

  const smsOptIn = body.sms_opt_in === undefined ? current.sms_opt_in : body.sms_opt_in === true;
  const emailOptIn = body.email_opt_in === undefined ? current.email_opt_in : body.email_opt_in === true;

  let phone = current.member_phone;
  if (body.member_phone !== undefined) {
    if (body.member_phone === null || body.member_phone === '') {
      phone = null;
    } else if (typeof body.member_phone !== 'string') {
      return { ok: false, status: 400, error: 'Enter a valid phone number.' };
    } else {
      const normalized = normalizePhone(body.member_phone);
      if (!normalized) {
        return { ok: false, status: 400, error: 'Enter a valid phone number.' };
      }
      phone = normalized;
    }
  } else if (phone) {
    phone = normalizePhone(phone) || phone;
  }

  if (smsOptIn) {
    if (current.sms_stopped_at) {
      return { ok: false, status: 409, error: TEXT_ALERT_STOPPED };
    }
    if (!phone || !normalizePhone(phone)) {
      return { ok: false, status: 400, error: 'A valid phone number is required to turn on text alerts.' };
    }
    if (!current.sms_opt_in && body.sms_consent !== true) {
      return { ok: false, status: 400, error: 'Confirm that you agree to receive text alerts.' };
    }
  }

  return {
    ok: true,
    value: {
      sms_opt_in: smsOptIn,
      email_opt_in: emailOptIn,
      member_phone: phone,
    },
  };
}
