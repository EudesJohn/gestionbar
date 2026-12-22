import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../src/App';

const state = vi.hoisted(() => ({ loading: false, mfa: null as null | { needsEnrollment: boolean }, profile: null, error: '', passwordChangeRequired: false }));
vi.mock('../src/store', () => ({ useStore: () => ({ ...state, data: {}, demo: false, online: true, pending: [] }) }));
vi.mock('virtual:pwa-register/react', () => ({ useRegisterSW: () => ({ needRefresh: [true, vi.fn()], updateServiceWorker: vi.fn() }) }));

beforeEach(() => { state.loading = false; state.mfa = null; state.error = ''; state.passwordChangeRequired = false; });
describe('application updates before authentication', () => {
  it('offers the pending update while the user is stuck on login', () => {
    state.error = 'SESSION_EXPIRED';
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('Heureux de vous retrouver.');
    expect(html).toContain('Mettre à jour');
  });
  it('offers the pending update even while session loading is blocked', () => {
    state.loading = true;
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('Votre bar prend place');
    expect(html).toContain('Mettre à jour');
  });
  it('blocks a manager with a temporary password until a personal password is chosen', () => {
    state.passwordChangeRequired = true;
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('Choisissez votre mot de passe.');
    expect(html).toContain('Nouveau mot de passe');
    expect(html).not.toContain('Heureux de vous retrouver.');
  });
});
