'use client';

import { useCallback, useEffect, useState } from 'react';
import { type CCSession } from '@/lib/cc-data';
import { T, O, CARD_BG, CARD_BORDER } from './ui';
import {
  EMAIL_ALERT_HELP,
  TEXT_ALERT_CONSENT,
  TEXT_ALERT_STOPPED,
  TEXT_ALERT_UNAVAILABLE,
  TEXT_ALERT_VIEWER,
} from '@/lib/alert-settings';

interface Settings {
  available: boolean;
  eligible?: boolean;
  sms_opt_in?: boolean;
  email_opt_in?: boolean;
  member_phone?: string | null;
  sms_stopped?: boolean;
  reason?: string;
  error?: string;
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  background: 'rgba(255,255,255,.05)',
  border: '1px solid rgba(0,212,184,.14)',
  borderRadius: 10,
  padding: '10px 12px',
  fontSize: 13,
  color: '#eef2f8',
  fontFamily: O,
  outline: 'none',
  marginBottom: 8,
};

const labelStyle: React.CSSProperties = {
  fontFamily: T,
  fontSize: 9,
  color: '#7a9bbf',
  textTransform: 'uppercase',
  letterSpacing: '.16em',
  marginBottom: 6,
  display: 'block',
};

export default function AlertSettingsCard({ session }: { session: CCSession }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [phone, setPhone] = useState('');
  const [smsOn, setSmsOn] = useState(false);
  const [emailOn, setEmailOn] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.access_token}`,
  };

  const apply = (d: Settings) => {
    setSettings(d);
    setPhone(d.member_phone || '');
    setSmsOn(Boolean(d.sms_opt_in));
    setEmailOn(Boolean(d.email_opt_in));
    setConsent(Boolean(d.sms_opt_in));
  };

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/circle/alert-settings', {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
      });
      const d = (await r.json().catch(() => ({}))) as Settings;
      if (!r.ok && d.available !== false) {
        setSettings({ available: false, error: d.error || TEXT_ALERT_UNAVAILABLE });
        return;
      }
      apply(d.available === false ? { available: false, error: d.error || TEXT_ALERT_UNAVAILABLE } : d);
    } catch {
      setSettings({ available: false, error: TEXT_ALERT_UNAVAILABLE });
    }
  }, [session.access_token]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!settings?.available || !settings.eligible || busy) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const turningOn = smsOn && !settings.sms_opt_in;
      const r = await fetch('/api/circle/alert-settings', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sms_opt_in: smsOn,
          email_opt_in: emailOn,
          member_phone: phone.trim() || null,
          sms_consent: turningOn ? consent : true,
        }),
      });
      const d = (await r.json().catch(() => ({}))) as Settings & { ok?: boolean; error?: string };
      if (!r.ok) {
        setError(d.error || 'Could not save alert settings.');
        return;
      }
      apply(d);
      setSaved(true);
    } catch {
      setError('Could not save alert settings.');
    } finally {
      setBusy(false);
    }
  };

  if (!settings) {
    return (
      <div style={{ background: CARD_BG, border: CARD_BORDER, borderRadius: 12, padding: 14, fontSize: 12, color: '#7a9bbf' }}>
        Loading alert settings...
      </div>
    );
  }

  if (!settings.available) {
    return (
      <div style={{ background: CARD_BG, border: CARD_BORDER, borderRadius: 12, padding: 14, fontSize: 12, color: '#7a9bbf', lineHeight: 1.55 }}>
        {settings.error || TEXT_ALERT_UNAVAILABLE}
      </div>
    );
  }

  if (!settings.eligible) {
    return (
      <div style={{ background: CARD_BG, border: CARD_BORDER, borderRadius: 12, padding: 14, fontSize: 12, color: '#7a9bbf', lineHeight: 1.55 }}>
        {settings.reason || TEXT_ALERT_VIEWER}
      </div>
    );
  }

  const stopped = Boolean(settings.sms_stopped);

  return (
    <div style={{ background: CARD_BG, border: CARD_BORDER, borderRadius: 12, padding: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Text alerts</div>
      <p style={{ fontSize: 12, color: '#7a9bbf', lineHeight: 1.55, marginBottom: 12 }}>
        {TEXT_ALERT_CONSENT}
      </p>

      {stopped && (
        <div
          style={{
            background: 'rgba(212,168,67,.1)',
            border: '1px solid rgba(212,168,67,.3)',
            borderRadius: 10,
            padding: 10,
            fontSize: 12,
            color: '#d4a843',
            lineHeight: 1.55,
            marginBottom: 12,
          }}
        >
          {TEXT_ALERT_STOPPED}
        </div>
      )}

      <label style={labelStyle} htmlFor="alert-phone">Phone number</label>
      <input
        id="alert-phone"
        type="tel"
        autoComplete="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="3125550101"
        style={inputStyle}
      />

      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 10, cursor: stopped ? 'not-allowed' : 'pointer' }}>
        <input
          type="checkbox"
          checked={smsOn}
          disabled={stopped && !smsOn}
          onChange={(e) => {
            setSmsOn(e.target.checked);
            if (!e.target.checked) setConsent(false);
          }}
          style={{ marginTop: 3 }}
        />
        <span style={{ fontSize: 12, lineHeight: 1.5 }}>Send me text alerts</span>
      </label>

      {smsOn && !settings.sms_opt_in && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 10, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span style={{ fontSize: 12, lineHeight: 1.5, color: '#eef2f8' }}>
            I agree to receive CareCircle alert texts at this number. Message and data rates may apply. I can reply STOP to stop.
          </span>
        </label>
      )}

      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 8, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={emailOn}
          onChange={(e) => setEmailOn(e.target.checked)}
          style={{ marginTop: 3 }}
        />
        <span style={{ fontSize: 12, lineHeight: 1.5 }}>Send me email alerts</span>
      </label>
      <p style={{ fontSize: 11, color: '#7a9bbf', lineHeight: 1.5, marginBottom: 12 }}>{EMAIL_ALERT_HELP}</p>

      <button
        onClick={save}
        disabled={busy || (smsOn && !settings.sms_opt_in && !consent) || (smsOn && stopped)}
        style={{
          width: '100%',
          padding: '11px 0',
          borderRadius: 10,
          border: 'none',
          cursor: busy ? 'not-allowed' : 'pointer',
          background: 'linear-gradient(135deg,#00d4b8,#00b89e)',
          color: '#07101f',
          fontSize: 12,
          fontWeight: 700,
          fontFamily: O,
          opacity: busy ? 0.6 : 1,
        }}
      >
        {busy ? 'Saving...' : 'Save alert settings'}
      </button>
      {error && <div style={{ marginTop: 8, fontSize: 11, color: '#e8526e' }}>{error}</div>}
      {saved && !error && <div style={{ marginTop: 8, fontSize: 11, color: '#4ade80' }}>Alert settings saved.</div>}
    </div>
  );
}
