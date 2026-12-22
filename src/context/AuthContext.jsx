import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { API_ENDPOINTS } from '../config/api';

const AuthContext = createContext(null);

const USER_STORAGE_KEY = 'qr_portal_user';
const TOKEN_STORAGE_KEY = 'qr_portal_token';
const SESSION_EXPIRED_MSG = 'Your session has expired. Please sign in again.';
const MAX_TIMEOUT_MS = 2147483647; // 32-bit signed int max for setTimeout
const VERIFY_THROTTLE_MS = 60 * 1000; // 1 minute

function parseJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function getTokenRemainingMs(token) {
  const payload = parseJwtPayload(token);
  if (!payload) return -1;
  if (typeof payload.exp !== 'number') return Infinity;
  return payload.exp * 1000 - Date.now();
}

function isTokenValid(token) {
  return getTokenRemainingMs(token) > 0;
}

function clearStoredAuth() {
  localStorage.removeItem(USER_STORAGE_KEY);
  localStorage.removeItem(TOKEN_STORAGE_KEY);
}

function readInitialAuthState() {
  const savedUserRaw = localStorage.getItem(USER_STORAGE_KEY);
  const savedToken = localStorage.getItem(TOKEN_STORAGE_KEY) || '';

  if (!savedUserRaw && !savedToken) {
    return { user: null, token: '', sessionMessage: '' };
  }

  try {
    const parsedUser = savedUserRaw ? JSON.parse(savedUserRaw) : null;
    if (!parsedUser || !savedToken || !isTokenValid(savedToken)) {
      clearStoredAuth();
      return { user: null, token: '', sessionMessage: SESSION_EXPIRED_MSG };
    }
    return { user: parsedUser, token: savedToken, sessionMessage: '' };
  } catch {
    clearStoredAuth();
    return { user: null, token: '', sessionMessage: SESSION_EXPIRED_MSG };
  }
}

export const AuthProvider = ({ children }) => {
  const initial = useRef(readInitialAuthState());
  const [user, setUser] = useState(initial.current.user);
  const [token, setToken] = useState(initial.current.token);
  const [sessionMessage, setSessionMessage] = useState(initial.current.sessionMessage);
  const lastVerifiedAtRef = useRef(0);

  const clearSessionMessage = useCallback(() => {
    setSessionMessage('');
  }, []);

  const logout = useCallback((reason = '') => {
    setUser(null);
    setToken('');
    clearStoredAuth();
    if (reason && typeof reason === 'string') {
      setSessionMessage(reason);
    } else {
      setSessionMessage('');
    }
    fetch(API_ENDPOINTS.QR_AUTH_LOGOUT, {
      method: 'POST',
      credentials: 'include',
    }).catch(() => {});
  }, []);

  const login = useCallback(async (username, password, turnstileToken) => {
    const res = await fetch(API_ENDPOINTS.QR_AUTH_LOGIN, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username,
        password,
        ...(turnstileToken ? { turnstileToken } : {}),
      }),
    });

    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(json.message || 'Login failed. Please check your credentials.');
    }

    const userData = json.data;
    const userToken = json.token || '';

    if (!userToken || !isTokenValid(userToken)) {
      throw new Error('Received an invalid authentication token.');
    }

    setUser(userData);
    setToken(userToken);
    setSessionMessage('');
    lastVerifiedAtRef.current = Date.now();

    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(userData));
    localStorage.setItem(TOKEN_STORAGE_KEY, userToken);
    return userData;
  }, []);

  const verifySession = useCallback(
    async (force = false) => {
      if (!token) return;

      if (!isTokenValid(token)) {
        logout(SESSION_EXPIRED_MSG);
        return;
      }

      const now = Date.now();
      if (!force && now - lastVerifiedAtRef.current < VERIFY_THROTTLE_MS) {
        return;
      }
      lastVerifiedAtRef.current = now;

      try {
        const res = await fetch(API_ENDPOINTS.QR_AUTH_ME, {
          credentials: 'include',
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.status === 401 || res.status === 403) {
          const data = await res.json().catch(() => ({}));
          logout(data.message || SESSION_EXPIRED_MSG);
          return;
        }

        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (json?.success && json?.data) {
            setUser(json.data);
            localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(json.data));
          }
        }
      } catch {
        // Ignore transient network errors; token expiry timer still enforces expiration
      }
    },
    [token, logout]
  );

  // Verify session on mount / token change and schedule proactive expiry logout
  useEffect(() => {
    if (!token) return;

    const remainingMs = getTokenRemainingMs(token);
    if (remainingMs <= 0) {
      logout(SESSION_EXPIRED_MSG);
      return;
    }

    verifySession(true);

    let timerId;
    if (Number.isFinite(remainingMs)) {
      const delay = Math.min(remainingMs, MAX_TIMEOUT_MS);
      timerId = setTimeout(() => {
        if (!isTokenValid(token)) {
          logout(SESSION_EXPIRED_MSG);
        }
      }, delay);
    }

    return () => {
      if (timerId) clearTimeout(timerId);
    };
  }, [token, logout, verifySession]);

  // Re-verify when tab regains focus or becomes visible
  useEffect(() => {
    if (!token) return;

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (!isTokenValid(token)) {
        logout(SESSION_EXPIRED_MSG);
        return;
      }
      verifySession(false);
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [token, logout, verifySession]);

  // Sync logout / login across browser tabs
  useEffect(() => {
    const handleStorage = (e) => {
      if (e.key === TOKEN_STORAGE_KEY || e.key === USER_STORAGE_KEY) {
        const nextToken = localStorage.getItem(TOKEN_STORAGE_KEY) || '';
        const nextUserRaw = localStorage.getItem(USER_STORAGE_KEY);
        if (!nextToken || !nextUserRaw || !isTokenValid(nextToken)) {
          setUser(null);
          setToken('');
          clearStoredAuth();
        } else {
          try {
            setUser(JSON.parse(nextUserRaw));
            setToken(nextToken);
          } catch {
            setUser(null);
            setToken('');
            clearStoredAuth();
          }
        }
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Authenticated fetch wrapper that auto-logs out on 401
  const authFetch = useCallback(
    async (url, options = {}) => {
      if (!token || !isTokenValid(token)) {
        logout(SESSION_EXPIRED_MSG);
        throw new Error(SESSION_EXPIRED_MSG);
      }

      const headers = new Headers(options.headers || {});
      if (!headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const res = await fetch(url, {
        ...options,
        credentials: options.credentials || 'include',
        headers,
      });

      if (res.status === 401) {
        const data = await res.clone().json().catch(() => ({}));
        logout(data.message || SESSION_EXPIRED_MSG);
      }

      return res;
    },
    [token, logout]
  );

  const isAuthenticated = Boolean(user && token && isTokenValid(token));
  const isAdmin = isAuthenticated && (user?.role === 'admin' || user?.username === 'admin');

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        login,
        logout,
        authFetch,
        isAuthenticated,
        isAdmin,
        sessionMessage,
        clearSessionMessage,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
