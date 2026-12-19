import { useEffect, useState } from 'react';
import { apiRequest } from './api.js';
import GoogleMark from './GoogleMark.jsx';

export default function AuthScreen({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [methods, setMethods] = useState({ emailDelivery: false, google: false });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [methodsError, setMethodsError] = useState('');
  const [methodsLoading, setMethodsLoading] = useState(true);

  useEffect(() => {
    const logoutNotice = window.sessionStorage.getItem('lop-logout-notice');
    if (logoutNotice) {
      setNotice(logoutNotice);
      window.sessionStorage.removeItem('lop-logout-notice');
    }
    apiRequest('/auth/methods')
      .then(setMethods)
      .catch((requestError) => setMethodsError(requestError.message))
      .finally(() => setMethodsLoading(false));
    const query = new URLSearchParams(window.location.search);
    const authError = query.get('auth');
    if (authError) {
      const googleMessages = {
        'google-unverified': 'Google no confirmó un correo verificado para esta cuenta.',
        'google-conflict': 'La cuenta de Google tiene una vinculación que debe revisarse.',
        'google-link-required': 'Ya existe una cuenta con ese correo. Inicia sesión con el método con que la creaste antes de vincular Google.',
        'google-link-session-required': 'La sesión venció durante la vinculación. Inicia sesión y vuelve a intentarlo.',
        'google-config-error': 'GOOGLE-03: Google rechazó las credenciales OAuth del servidor.',
        'google-state-error': 'GOOGLE-01: No se pudo validar la sesión de retorno de Google. Inicia nuevamente desde este navegador.',
        'google-transaction-error': 'GOOGLE-02: No se pudo procesar el retorno de Google en D1.',
        'google-grant-error': 'GOOGLE-04: Google rechazó el código de autorización.',
        'google-request-error': 'GOOGLE-05: Google no devolvió una autorización válida.',
        'google-token-error': 'GOOGLE-06: No se pudo intercambiar la autorización con Google.',
        'google-token-transport': 'GOOGLE-06-A: La conexión HTTPS de Cloudflare con Google falló.',
        'google-token-timeout': 'GOOGLE-06-T: Google no respondió dentro del tiempo permitido.',
        'google-token-format': 'GOOGLE-06-J: Google no devolvió el token de identidad esperado.',
        'google-keys-error': 'GOOGLE-07: No se pudo obtener la clave pública de Google.',
        'google-identity-error': 'GOOGLE-08: No se pudo verificar la identidad firmada de Google.',
        'google-account-error': 'GOOGLE-09: No se pudo registrar o consultar la cuenta en D1.',
        'google-session-error': 'GOOGLE-10: No se pudo crear la sesión de LOP Planificador.',
        'google-cancelled': 'Cancelaste el inicio de sesión con Google.',
      };
      const tokenHttp = /^google-token-http-([345]\d{2})$/.exec(authError);
      setError(tokenHttp ? 'GOOGLE-06-H' + tokenHttp[1] + ': El servidor de Google respondió HTTP ' + tokenHttp[1] + '.' : (googleMessages[authError] || 'No se pudo completar el inicio de sesión oficial de Google.'));
      window.history.replaceState({}, '', window.location.pathname);
    }
    if (query.get('connection') === 'facebook-error') {
      const reasons = {
        cancelled: 'Cancelaste la autorización de Facebook. Puedes iniciar sesión y volver a intentarlo.',
        'invalid-state': 'No se pudo validar el retorno de Facebook. Inicia sesión y vuelve a iniciar la conexión.',
        'state-expired': 'La autorización de Facebook venció. Inicia sesión y vuelve a iniciar la conexión.',
        'session-expired': 'La sesión local venció durante la autorización. Inicia sesión y vuelve a intentarlo.',
        'not-configured': 'La conexión requiere configurar las credenciales de Meta y la clave local de cifrado.',
        'permissions-missing': 'Meta no concedió todos los permisos solicitados para conectar páginas.',
        'no-manageable-pages': 'Meta autorizó la cuenta, pero no devolvió páginas administrables.',
        'provider-error': 'Meta rechazó o no pudo completar la conexión. El detalle se mostrará al iniciar sesión.',
      };
      setError(reasons[query.get('reason')] || 'No se pudo completar la conexión oficial de Facebook.');
    }
  }, []);

  const run = async (action, nextMode = null) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await action();
      if (result?.user) await onAuthenticated(result.user);
      if (result?.message) setNotice(result.message);
      if (nextMode) {
        if (mode === 'register' || mode === 'reset') setPassword('');
        setMode(nextMode);
      }
      return result;
    } catch (requestError) {
      setError(requestError.message);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const submitLogin = (event) => {
    event.preventDefault();
    run(() => apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }));
  };

  const submitRegistration = (event) => {
    event.preventDefault();
    run(() => apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    }), 'verify');
  };

  const submitVerification = (event) => {
    event.preventDefault();
    run(() => apiRequest('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }));
  };

  const sendVerificationAgain = () => run(() => apiRequest('/auth/verification/send', {
    method: 'POST',
    body: JSON.stringify({ email }),
  }));

  const submitRecovery = (event) => {
    event.preventDefault();
    run(() => apiRequest('/auth/password/recovery', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }), 'reset');
  };

  const submitPasswordReset = (event) => {
    event.preventDefault();
    run(() => apiRequest('/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify({ email, code, password }),
    }), 'login');
  };

  const canRegister = methods.registration ?? methods.emailDelivery;
  const isRegister = mode === 'register';
  const isVerify = mode === 'verify';
  const isRecovery = mode === 'recovery';
  const isReset = mode === 'reset';
  const isEmailCodeFlow = isVerify || isReset;
  const title = isRegister
    ? 'Crear cuenta'
    : isVerify
      ? 'Verifica tu correo'
      : isRecovery
        ? 'Recuperar contraseña'
        : isReset
          ? 'Establece una contraseña nueva'
          : 'Inicia sesión';
  const description = isRegister
    ? 'Crea tu cuenta. Te enviaremos un código real para confirmar tu correo.'
    : isVerify
      ? `Enviamos un código a ${email}. Caduca en 10 minutos.`
      : isRecovery
        ? methods.emailDelivery
          ? 'Te enviaremos un código de un solo uso al correo de tu cuenta.'
          : 'La recuperación requiere que el servicio de correo esté disponible.'
        : isReset
          ? 'Escribe el código enviado a tu correo y tu nueva contraseña.'
          : 'Accede a tus espacios y borradores de LOP Planificador.';

  const submit = isRegister ? submitRegistration
    : isVerify ? submitVerification
      : isRecovery ? submitRecovery
        : isReset ? submitPasswordReset : submitLogin;

  return (
    <main className="auth-page">
      <section className={`auth-card${mode === 'login' ? ' auth-card--login' : ''}`} aria-labelledby="auth-title">
        <div className="auth-heading">
        <div className="auth-brand" aria-label="LOP Planificador">
          <span className="brand-mark">L</span>
          <span className="brand-copy"><strong>LOP</strong><small>PLANIFICADOR</small></span>
        </div>
        <p className="eyebrow">{isEmailCodeFlow ? 'SEGURIDAD DEL CORREO' : 'ESPACIO PERSONAL'}</p>
        <h1 id="auth-title">{title}</h1>
        <p className="auth-description">{description}</p>
        </div>

        <div className="auth-main">
        {methodsError && <p className="auth-error" role="alert">{methodsError}</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {notice && <p className="auth-success" role="status">{notice}</p>}

        {isVerify && (
          <form className="auth-form" onSubmit={submit}>
            <label className="field-label" htmlFor="verify-code">Código de seis dígitos</label>
            <input id="verify-code" autoComplete="one-time-code" inputMode="numeric" maxLength="6" onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} pattern="\d{6}" required value={code} />
            <button className="primary-button auth-submit" disabled={busy} type="submit">{busy ? 'Verificando…' : 'Verificar correo'}</button>
            <button className="auth-text-button" disabled={busy} onClick={sendVerificationAgain} type="button">Enviar otro código</button>
          </form>
        )}

        {isRecovery && (
          <form className="auth-form" onSubmit={submit}>
            <label className="field-label" htmlFor="recovery-email">Correo electrónico</label>
            <input id="recovery-email" autoComplete="email" maxLength="254" onChange={(event) => setEmail(event.target.value)} required type="email" value={email} />
            <button className="primary-button auth-submit" disabled={busy || methodsLoading || !methods.emailDelivery} type="submit">{busy ? 'Enviando…' : 'Enviar código'}</button>
            {!methods.emailDelivery && <p className="auth-hint" role="status">{methodsLoading ? 'Consultando disponibilidad del servicio de correo…' : 'El servicio de recuperación de contraseña aún no está disponible en el servidor.'}</p>}
          </form>
        )}

        {(isRegister || isReset || mode === 'login') && (
          <form className="auth-form" onSubmit={submit}>
            {isRegister && (
              <>
                <label className="field-label" htmlFor="auth-name">Nombre</label>
                <input id="auth-name" autoComplete="name" maxLength="80" onChange={(event) => setName(event.target.value)} required value={name} />
              </>
            )}
            <label className="field-label" htmlFor="auth-email">Correo electrónico</label>
            <input id="auth-email" autoComplete="email" maxLength="254" onChange={(event) => setEmail(event.target.value)} required type="email" value={email} />
            {isReset && (
              <>
                <label className="field-label" htmlFor="reset-code">Código de seis dígitos</label>
                <input id="reset-code" autoComplete="one-time-code" inputMode="numeric" maxLength="6" onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} pattern="\d{6}" required value={code} />
              </>
            )}
            <label className="field-label" htmlFor="auth-password">{isReset ? 'Nueva contraseña' : 'Contraseña'}</label>
            <input
              id="auth-password"
              autoComplete={isRegister || isReset ? 'new-password' : 'current-password'}
              maxLength="128"
              minLength={isRegister || isReset ? 12 : undefined}
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
            {(isRegister || isReset) && <p className="auth-hint">Usa al menos 12 caracteres.</p>}
            <button className="primary-button auth-submit" disabled={busy || (isRegister && !canRegister)} type="submit">
              {busy ? 'Un momento…' : isRegister ? 'Crear cuenta' : isReset ? 'Cambiar contraseña' : 'Iniciar sesión'}
            </button>
            {isRegister && !canRegister && <p className="auth-hint">El registro de nuevas cuentas aún no está disponible.</p>}
          </form>
        )}

        {mode === 'login' && (
          methods.google ? (
            <a className="google-auth-button" href="/api/auth/google">
              <GoogleMark />
              Continuar con Google
            </a>
          ) : (
            <button className="google-auth-button" type="button" disabled aria-describedby="google-access-status">
              <GoogleMark />
              Continuar con Google
            </button>
          )
        )}

        {mode === 'login' && (
          <button className="auth-text-button auth-recovery-link" onClick={() => { setMode('recovery'); setPassword(''); setError(''); setNotice(''); }} type="button">
            ¿Olvidaste tu contraseña?
          </button>
        )}

        {(mode === 'register' || isRecovery || isReset) && (
          <p className="auth-switch">
            {isRecovery || isReset ? '¿Recordaste tu contraseña?' : isRegister ? '¿Ya tienes una cuenta?' : '¿Primera vez en LOP?'}{' '}
            <button onClick={() => { setMode('login'); setPassword(''); setCode(''); setError(''); setNotice(''); }} type="button">
              Iniciar sesión
            </button>
          </p>
        )}
        {mode === 'login' && (
          <p className="auth-switch">
            ¿Primera vez en LOP?{' '}
            <button disabled={!canRegister} onClick={() => { setMode('register'); setError(''); setNotice(''); }} type="button">
              Crear cuenta con correo
            </button>
          </p>
        )}
        {isVerify && (
          <p className="auth-switch">
            <button onClick={() => { setMode('login'); setCode(''); setError(''); setNotice(''); }} type="button">Volver al inicio de sesión</button>
          </p>
        )}
        </div>
        {mode === 'login' && (
          <aside className="auth-support" aria-label="Disponibilidad del acceso">
            {methodsLoading ? (
              <p id="google-access-status" className="auth-support-note" role="status">Consultando disponibilidad del acceso…</p>
            ) : (
              <>
                {!methods.google && <p id="google-access-status" className="auth-support-note">{methodsError ? 'No se pudo consultar la disponibilidad de Google.' : 'El acceso con Google está pendiente de activar en el servidor.'}</p>}
                {!methods.emailDelivery && <p className="auth-support-note">La creación de cuentas por correo y la recuperación de contraseña requieren habilitar el servicio de correo.</p>}
                {methods.emailDelivery && !canRegister && <p className="auth-support-note">El registro de nuevas cuentas permanece pendiente de habilitación.</p>}
              </>
            )}
          </aside>
        )}
        {mode !== 'login' && <p className="auth-local-note">Los servicios de correo y Google solo se habilitan con credenciales reales.</p>}
      </section>
    </main>
  );
}
