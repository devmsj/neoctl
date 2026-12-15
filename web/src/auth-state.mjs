import { reactive } from 'vue';
export const authState = reactive({ ready: false, isolation: false, user: null, adminOwnerUsername: '' });
export const isIsolationAdmin = () => authState.isolation && authState.user?.role === 'admin';
export const authStorageSuffix = () => authState.isolation ? `.user.${authState.user?.username || 'anonymous'}` : '';
/** An administrator's login starts with no session open: forget the one this tab last showed (and its owner). */
export function forgetAdminView(username) {
  try {
    sessionStorage.removeItem(`neoctl-web.sessionId.user.${username}`);
    sessionStorage.removeItem('neoctl-web.adminOwnerUsername');
  } catch {}
}
