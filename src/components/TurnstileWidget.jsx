import React, { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';

const TURNSTILE_SCRIPT_ID = 'cloudflare-turnstile-script';

function loadTurnstileScript(onReady) {
  if (window.turnstile && typeof window.turnstile.render === 'function') {
    onReady();
    return;
  }

  window.__onTurnstileLoadCallbacks = window.__onTurnstileLoadCallbacks || [];
  window.__onTurnstileLoadCallbacks.push(onReady);

  if (!document.getElementById(TURNSTILE_SCRIPT_ID)) {
    window.__onTurnstileScriptLoaded = () => {
      const callbacks = window.__onTurnstileLoadCallbacks || [];
      window.__onTurnstileLoadCallbacks = [];
      callbacks.forEach((cb) => cb());
    };

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__onTurnstileScriptLoaded&render=explicit';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }
}

const TurnstileWidget = forwardRef(function TurnstileWidget(
  { siteKey, theme = 'light', onChange, onExpired },
  ref
) {
  const containerRef = useRef(null);
  const widgetIdRef = useRef(null);
  const callbacksRef = useRef({ onChange, onExpired });

  callbacksRef.current = { onChange, onExpired };

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (
        widgetIdRef.current !== null &&
        window.turnstile &&
        typeof window.turnstile.reset === 'function'
      ) {
        window.turnstile.reset(widgetIdRef.current);
      }
    },
  }));

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;

    loadTurnstileScript(() => {
      if (cancelled || !containerRef.current || widgetIdRef.current !== null) return;
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme,
        callback: (token) => callbacksRef.current.onChange?.(token),
        'expired-callback': () => {
          callbacksRef.current.onChange?.('');
          callbacksRef.current.onExpired?.();
        },
        'error-callback': () => {
          callbacksRef.current.onChange?.('');
        },
      });
    });

    return () => {
      cancelled = true;
      if (
        widgetIdRef.current !== null &&
        window.turnstile &&
        typeof window.turnstile.remove === 'function'
      ) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, theme]);

  if (!siteKey) return null;

  return <div ref={containerRef} className="flex justify-center" />;
});

export default TurnstileWidget;
