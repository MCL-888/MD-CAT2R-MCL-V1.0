import React, {useEffect, useState} from 'react';
import {verifyPin} from '../services/appSettings';

interface PinLockGateProps {
  expectedHash: string;
  onUnlock: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

const ATTEMPTS_KEY = 'md_catalogos_2r_pin_guard';
const MAX_FREE_ATTEMPTS = 5;

interface GuardState {
  failures: number;
  lockUntil: number;
}

function readGuard(): GuardState {
  try {
    const raw = localStorage.getItem(ATTEMPTS_KEY);
    if (!raw) return {failures: 0, lockUntil: 0};
    const parsed = JSON.parse(raw) as Partial<GuardState>;
    return {
      failures: typeof parsed.failures === 'number' && parsed.failures >= 0 ? parsed.failures : 0,
      lockUntil: typeof parsed.lockUntil === 'number' && parsed.lockUntil > 0 ? parsed.lockUntil : 0,
    };
  } catch {
    return {failures: 0, lockUntil: 0};
  }
}

function writeGuard(state: GuardState): void {
  try {
    if (state.failures === 0 && state.lockUntil === 0) {
      localStorage.removeItem(ATTEMPTS_KEY);
    } else {
      localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore storage errors
  }
}

export const PinLockGate: React.FC<PinLockGateProps> = ({
  expectedHash,
  onUnlock,
  theme,
  onToggleTheme,
}) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [guard, setGuard] = useState<GuardState>(() => readGuard());
  const [nowMs, setNowMs] = useState(() => Date.now());

  const remainingSec = Math.max(0, Math.ceil((guard.lockUntil - nowMs) / 1000));
  const isLockedOut = remainingSec > 0;

  useEffect(() => {
    if (!isLockedOut) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [isLockedOut]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLockedOut) return;
    if (!pin.trim()) {
      setError('Ingresa tu PIN de acceso.');
      return;
    }
    setChecking(true);
    setError('');
    try {
      const ok = await verifyPin(pin, expectedHash);
      if (ok) {
        const clean = {failures: 0, lockUntil: 0};
        setGuard(clean);
        writeGuard(clean);
        onUnlock();
      } else {
        const nextFailures = guard.failures + 1;
        let lockUntil = 0;
        if (nextFailures >= MAX_FREE_ATTEMPTS) {
          const penaltySteps = Math.min(4, nextFailures - MAX_FREE_ATTEMPTS);
          lockUntil = Date.now() + 30_000 * Math.pow(2, penaltySteps);
        }
        const nextGuard = {failures: nextFailures, lockUntil};
        setGuard(nextGuard);
        writeGuard(nextGuard);
        setNowMs(Date.now());
        setError(
          lockUntil > 0
            ? `Demasiados intentos. Espera ${Math.ceil((lockUntil - Date.now()) / 1000)} s para volver a intentar.`
            : 'PIN incorrecto. Verifica e intenta de nuevo.',
        );
        setPin('');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-col">
        <div className="hero-navy">
          <div className="md-badge" aria-hidden="true">
            MD
          </div>
          <div style={{flex: 1, minWidth: 0}}>
            <div className="head-font" style={{fontSize: '22px', fontWeight: 800, letterSpacing: '0.4px'}}>
              MD CATÁLOGOS 2R
            </div>
            <div style={{fontSize: '12.5px', color: '#7DD3FC', fontWeight: 500}}>
              Refacciones MD · Acceso protegido
            </div>
          </div>
          <button
            type="button"
            className="icon-circle-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>

        <form className="card" onSubmit={handleSubmit}>
          <div className="sec-head">
            <h1 className="sec-title">Desbloquear catálogos</h1>
            <span className="badge b-info">PIN activo</span>
          </div>
          <p style={{fontSize: '13px', color: 'var(--muted)', margin: '0 0 12px 0'}}>
            Ingresa tu PIN local para consultar las láminas y fichas técnicas.
          </p>

          <label htmlFor="pinGateInput" className="field-lbl">
            PIN (4 a 8 dígitos)
          </label>
          <input
            id="pinGateInput"
            className="inp mono"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={8}
            autoFocus
            disabled={isLockedOut}
            value={pin}
            aria-describedby={error || isLockedOut ? 'pinGateError' : undefined}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="••••"
            style={{marginBottom: error || isLockedOut ? '8px' : '12px', letterSpacing: '0.35em', fontSize: '18px'}}
          />

          {(error || isLockedOut) && (
            <div
              id="pinGateError"
              role="alert"
              style={{
                background: 'var(--red-bg)',
                color: 'var(--red-text)',
                fontSize: '12.5px',
                fontWeight: 700,
                padding: '8px 10px',
                borderRadius: '10px',
                marginBottom: '12px',
              }}
            >
              {isLockedOut
                ? `Demasiados intentos fallidos. Reintenta en ${remainingSec} s.`
                : error}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-pri"
            style={{width: '100%'}}
            disabled={checking || isLockedOut}
          >
            {checking
              ? 'Verificando…'
              : isLockedOut
                ? `Bloqueado (${remainingSec} s)`
                : 'Entrar a MD Catálogos 2R'}
          </button>
        </form>
      </div>
    </div>
  );
};
