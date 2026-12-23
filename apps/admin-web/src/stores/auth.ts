import { create } from 'zustand';
import { api, configureApi, refreshSession, setAccessToken } from '../lib/api';

export interface Me {
  user: {
    id: string;
    username: string;
    fullName: string;
    fullNameGu: string | null;
    preferredLanguage: 'en' | 'gu';
    mustChangePassword: boolean;
    homeBranchId: string | null;
  };
  roles: string[];
  roleNames?: { code: string; name: string; nameGu: string | null }[];
  permissions: string[];
  allBranches: boolean;
  branches: { id: string; code: string; name: string; nameGu: string | null }[];
}

interface AuthState {
  status: 'loading' | 'anonymous' | 'authenticated';
  token: string | null;
  me: Me | null;
  setToken: (t: string | null) => void;
  loadMe: () => Promise<Me>;
  restore: () => Promise<void>;
  logout: () => Promise<void>;
  /** Whether the user holds the permission; `a|b` means any one of them. */
  can: (permission: string) => boolean;
}

export const useAuth = create<AuthState>((set, get) => ({
  status: 'loading',
  token: null,
  me: null,
  setToken: (t) => set({ token: t }),
  loadMe: async () => {
    const me = await api.get<Me>('/auth/me');
    set({ me, status: 'authenticated' });
    return me;
  },
  /** On page load the access token is gone (memory only); the httpOnly cookie restores the session. */
  restore: async () => {
    if (await refreshSession()) {
      try {
        await get().loadMe();
        return;
      } catch {
        /* fall through */
      }
    }
    set({ status: 'anonymous', me: null });
  },
  logout: async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      /* session may already be gone */
    }
    setAccessToken(null);
    set({ status: 'anonymous', me: null });
  },
  can: (permission) => permission.split('|').some((p) => !!get().me?.permissions.includes(p)),
}));

configureApi({
  onTokenChange: (t) => useAuth.getState().setToken(t),
  onSessionLost: () => useAuth.setState({ status: 'anonymous', me: null }),
});
