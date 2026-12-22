import { expect, test } from '@playwright/test';
import type { BrowserContext, Page, WebSocketRoute } from '@playwright/test';
import { applyCommand } from '../../src/lib/domain';
import { emptyData } from '../../src/lib/seed';
import { today } from '../../src/lib/format';
import type { Command, Profile } from '../../src/types';

const admin: Profile = { id: '10000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };
const manager: Profile = { id: '10000000-0000-4000-8000-000000000002', name: 'Gérant Test', role: 'manager' };
const password = 'offline-test-password-only';
const emailFor = (profile: Profile) => `${profile.role}@test.example`;
function backend(modern = false, { withoutManager = false, direct = false }: { withoutManager?: boolean; direct?: boolean } = {}) {
  let data = emptyData(); data.securityVersion = 1;data.dailyCollectionVersion=1;if(!withoutManager)data.connectedManagerVersion=1;
  const profiles: Profile[] = withoutManager ? [admin] : [admin, manager];
  data.employees.push({ id: crypto.randomUUID(), name: 'Rose Test', hiredOn: today(), salary: 30000, status: 'active', phone: '', sponsor: '', color: '#ddd', restDay: 0 });
  data.products.push({ id: crypto.randomUUID(), name: 'Casier Test', category: 'Locale', pack: 1, stockUnit: 'case', stock: 100, price: 6000, cost: 4000, threshold: 2 });
  if(modern){data.featureVersion=4;data.settings.paymentDelayDays=5;data.employees[0].hiredOn='2026-01-01';Object.assign(data.products[0],{family:'sobebra',pack:24,stockUnit:'bottle',stock:240,price:800,cost:600,casePrice:19200});data.inventoryBaselines=[{productId:data.products[0].id,quantity:240,at:'2026-01-01T00:00:00.000Z'}];}
  if (!withoutManager) data = applyCommand(data, { type: 'manager.entrust', payload: { id: crypto.randomUUID(), date: today(), managerId: manager.id, note: 'Remise initiale', lines: [{ productId: data.products[0].id, quantity: 10 }] } }, admin);
  if(!withoutManager)data.managerLedger.push({id:crypto.randomUUID(),date:today(),managerId:admin.id,kind:'entrust',merchandiseDelta:1000000,cashDelta:0,momoDelta:0,employeeDebt:0,note:'Marchandise du compte connecté'});
  if(direct){Object.assign(data,{dailyControlVersion:1,attendanceStartsOn:today(),dailyReceiptVersion:1,dailyReceiptStartsOn:today(),attendance:[],dailyManagerPoints:[]});for(const entry of data.managerLedger){entry.sobebraDelta=entry.merchandiseDelta;entry.otherDelta=0;}}
  const receipts = new Map<string, Command>();
  const sockets = new Map<WebSocketRoute, { topic: string; join_ref?: string }>();
  let loseNextResponse = false; let rejectNext = false;
  let snapshotGate: (() => Promise<void>) | undefined;
  const push = () => {
    for (const [socket, info] of sockets) {
      socket.send(JSON.stringify([info.join_ref, null, info.topic, 'postgres_changes', { ids: [1], data: { schema: 'public', table: 'sync_events', type: 'UPDATE', commit_timestamp: new Date().toISOString(), columns: [], record: { id: 1, changed_at: new Date().toISOString() }, old_record: { id: 1 }, errors: null } }]));
    }
  };
  const attach = async (context: BrowserContext, actor = admin) => {
    await context.routeWebSocket(/offline-test\.supabase\.co/, socket => {
      socket.onMessage(message => {
        const raw = JSON.parse(String(message));
        const msg = Array.isArray(raw) ? { join_ref: raw[0], ref: raw[1], topic: raw[2], event: raw[3], payload: raw[4] } : raw;
        if (msg.event === 'phx_join') sockets.set(socket, { topic: msg.topic, join_ref: msg.join_ref });
        if (msg.event === 'phx_leave') sockets.delete(socket);
        if (['phx_join', 'phx_leave', 'heartbeat'].includes(msg.event)) socket.send(JSON.stringify([msg.join_ref, msg.ref, msg.topic, 'phx_reply', { status: 'ok', response: msg.event === 'phx_join' ? { postgres_changes: [{ id: 1, event: '*', schema: 'public', table: 'sync_events' }] } : {} }]));
      });
      socket.onClose(() => sockets.delete(socket));
    });
    await context.route('https://offline-test.supabase.co/**', async route => {
      const url = new URL(route.request().url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname.includes('/auth/v1/token')) {
        const credentials = route.request().postDataJSON();
        if (credentials.email !== emailFor(actor) || credentials.password !== password) return json({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
        const now = Math.floor(Date.now() / 1000);
        const token = `${btoa('{}')}.${btoa(JSON.stringify({ sub: actor.id, exp: now + 3600, amr: [{ method: 'password', timestamp: now }] }))}.signature`;
        return json({ access_token: token, refresh_token: 'synthetic-refresh-token', token_type: 'bearer', expires_in: 3600, user: { id: actor.id, email: emailFor(actor), aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } });
      }
      if (url.pathname.endsWith('/auth/v1/user')) return json({ id: actor.id, email: emailFor(actor), aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} });
      if (url.pathname.includes('/auth/v1/')) return json({});
      if (url.pathname.endsWith('/get_snapshot')) {
        const gate = snapshotGate; snapshotGate = undefined; if (gate) await gate();
        const snapshot = structuredClone(data);
        if (actor.role === 'manager') { snapshot.products.forEach(p => p.cost = 0); snapshot.employees.forEach(e => e.salary = 0); snapshot.audit = []; }
        return json({ data: snapshot, profile: actor, profiles });
      }
      if (url.pathname.endsWith('/apply_command')) {
        const { p_id: id, p_command: command } = route.request().postDataJSON() as { p_id: string; p_command: Command };
        if (rejectNext) { rejectNext = false; return json({ code: 'P0001', message: 'Journée déjà clôturée sur un autre appareil.' }, 400); }
        if (receipts.has(id)) { expect(command).toEqual(receipts.get(id)); return json({ ok: true, replayed: true }); }
        try { data = applyCommand(data, command, actor); receipts.set(id, command); }
        catch (e) { return json({ code: 'P0001', message: (e as Error).message }, 400); }
        push();
        if (loseNextResponse) { loseNextResponse = false; return route.abort('failed'); }
        return json({ ok: true });
      }
      return json(null);
    });
  };
  return { attach, get data() { return data; }, get receipts() { return receipts; }, get subscribers() { return sockets.size; }, push, addProfile: (profile: Profile) => { profiles.push(profile); push(); }, loseResponse: () => { loseNextResponse = true; }, reject: () => { rejectNext = true; },
    holdNextSnapshot: () => {
      let release!: () => void, begin!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const started = new Promise<void>(resolve => { begin = resolve; });
      snapshotGate = async () => { begin(); await held; };
      return { started, release };
    },
  };
}
async function signIn(page: Page, actor = admin, local = false) {
  await page.getByLabel('Nom d’utilisateur ou adresse e-mail', { exact: true }).fill(emailFor(actor));
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: local ? /^(Déverrouiller hors connexion|Ouvrir les données locales)$/ : 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
}
async function ready(page: Page) {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
}
async function sale(page: Page,collect=true) {
  await page.getByRole('button', { name: 'Enregistrer une prise', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Serveuse', { exact: true }).selectOption({ label: 'Rose Test' });
  await dialog.getByLabel('Montant total des produits pris (FCFA)', { exact: true }).fill('60000');
  await dialog.getByRole('button', { name: 'Enregistrer les produits pris', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  if(!collect)return;
  await page.getByRole('button',{name:'Point de la journée',exact:true}).click();
  const point=page.getByRole('dialog',{name:'Point de la journée',exact:true});
  await point.getByLabel('Cash rapporté par Rose Test (FCFA)',{exact:true}).fill('50000');
  await point.getByLabel('Mobile Money rapporté par Rose Test (FCFA)',{exact:true}).fill('5000');
  await point.getByLabel('Rappels et justification des absences',{exact:true}).fill('Autres employés absents');
  await point.getByRole('button',{name:'Enregistrer le point de la journée',exact:true}).click();
  await expect(point).not.toBeVisible();
}

test('an administrator creates and selects the first manager from the empty manager account', async ({ page, context }) => {
  const server = backend(true, { withoutManager: true }); await server.attach(context);
  let attempts = 0;
  const created: Profile = { id: '10000000-0000-4000-8000-000000000003', name: 'Premier Gérant', role: 'manager' };
  await context.route('**/api/accounts', async route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ username: created.name, role: 'manager' });
    expect(body).not.toHaveProperty('name');
    expect(body).not.toHaveProperty('email');
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Ce nom d’utilisateur est déjà utilisé.' }) });
    server.addProfile(created);
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ...created, username: body.username, mustChangePassword: true }) });
  });
  await page.goto('/'); await signIn(page); await ready(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Ouvrir le menu', exact: true }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confier des casiers', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Créer un gérant', exact: true }).click();
  let form = page.getByRole('dialog', { name: 'Créer un gérant', exact: true });
  await form.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(form).not.toBeVisible(); expect(attempts).toBe(0);
  await page.getByRole('button', { name: 'Créer un gérant', exact: true }).click();
  form = page.getByRole('dialog', { name: 'Créer un gérant', exact: true });
  await expect(form.getByLabel('Rôle', { exact: true })).toHaveValue('manager');
  await expect(form.getByLabel('Rôle', { exact: true })).toBeDisabled();
  await expect(form.getByLabel('Adresse e-mail de connexion', { exact: true })).toHaveCount(0);
  await form.getByLabel('Nom d’utilisateur', { exact: true }).fill(created.name);
  await form.getByLabel('Mot de passe temporaire', { exact: true }).fill('manager-creation-test-only');
  await form.getByRole('button', { name: 'Créer le gérant', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('nom d’utilisateur est déjà utilisé');
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: 'Créer le gérant', exact: true }).click();
  await expect(form).not.toBeVisible();
  await expect(page.getByLabel('Compte à consulter', { exact: true })).toHaveValue(created.id);
  await expect(page.getByRole('button', { name: 'Confier des casiers', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Créer un gérant', exact: true })).toHaveCount(0);
  expect(attempts).toBe(2);
  await page.reload();
  await page.getByRole('button', { name: 'Ouvrir le menu', exact: true }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await expect(page.getByLabel('Compte à consulter', { exact: true })).toHaveValue(created.id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a manager signs in with a username and must replace the temporary password on first login', async ({ page, context }) => {
  const temporaryPassword = 'temporary-manager-password';
  const personalPassword = 'personal-manager-password-2026';
  const server = backend(true);
  await server.attach(context, manager);
  let password = temporaryPassword;
  let mustChange = true;
  const authUser = () => ({
    id: manager.id, email: 'gerant.test@gestionbar.app', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: { name: manager.name, username: manager.name, must_change_password: mustChange },
    created_at: new Date().toISOString(),
  });
  await context.route('https://offline-test.supabase.co/auth/v1/token**', async route => {
    const credentials = route.request().postDataJSON();
    if (credentials.email !== 'gerant.test@gestionbar.app' || credentials.password !== password) {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid login credentials' }) });
    }
    const now = Math.floor(Date.now() / 1000);
    const token = `${btoa('{}')}.${btoa(JSON.stringify({ sub: manager.id, exp: now + 3600, amr: [{ method: 'password', timestamp: now }] }))}.signature`;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: token, refresh_token: 'synthetic-refresh-token', token_type: 'bearer', expires_in: 3600, user: authUser() }) });
  });
  await context.route('https://offline-test.supabase.co/auth/v1/user', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      expect(body.data?.must_change_password).toBe(false);
      expect(body.password).toBe(personalPassword);
      mustChange = false; password = body.password;
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(authUser()) });
  });
  await page.goto('/');
  await page.getByLabel('Nom d’utilisateur ou adresse e-mail', { exact: true }).fill('Gérant Test');
  await page.getByLabel('Mot de passe', { exact: true }).fill(temporaryPassword);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Choisissez votre mot de passe.' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Choisissez votre mot de passe.' })).toBeVisible();
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(personalPassword);
  await page.getByLabel('Confirmer le nouveau mot de passe', { exact: true }).fill(personalPassword);
  await page.getByRole('button', { name: 'Enregistrer mon mot de passe', exact: true }).click();
  await expect(page.getByText('Mot de passe modifié. Connectez-vous maintenant avec votre nouveau mot de passe.')).toBeVisible();
  await page.getByLabel('Nom d’utilisateur ou adresse e-mail', { exact: true }).fill('gerant test');
  await page.getByLabel('Mot de passe', { exact: true }).fill(personalPassword);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
  expect(mustChange).toBe(false);
});

test('a manager cannot open account creation from their account page', async ({ page, context }) => {
  const server = backend(true); await server.attach(context, manager);
  await page.goto('/'); await signIn(page, manager);
  await page.getByRole('navigation').getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Créer un gérant', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Enregistrer un dépôt', exact: true })).toBeEnabled();
});

test('direct server receipt and family split survive offline reopening and synchronize once', async ({ page, context }) => {
  const server = backend(true, { direct: true }); await server.attach(context);
  await page.goto('/'); await signIn(page); await ready(page);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Enregistrer le point d’une serveuse', exact: true }).click();
  const individual = page.getByRole('dialog', { name: 'Point d’une serveuse', exact: true });
  await individual.getByLabel('Situation de la serveuse', { exact: true }).selectOption('worked');
  await individual.getByLabel('Cash remis (FCFA)', { exact: true }).fill('5000');
  await individual.getByLabel('Momo remis (FCFA)', { exact: true }).fill('2000');
  await individual.getByLabel('Manquant (FCFA)', { exact: true }).fill('1000');
  await individual.getByRole('button', { name: 'Enregistrer et passer à la suivante', exact: true }).click();
  const point = page.getByRole('dialog', { name: 'Point de la journée', exact: true });
  await point.getByLabel('Autres produits vendus (FCFA)', { exact: true }).fill('0');
  await point.getByRole('button', { name: 'Valider le point de la journée', exact: true }).click();
  await expect(point).toContainText('Point de ce gérant validé');
  await point.getByRole('button', { name: 'Fermer', exact: true }).last().click();
  await expect(page.locator('.status-banner').filter({ hasText: '2 opération(s)' })).toBeVisible();
  expect(server.receipts.size).toBe(0);
  await page.close();
  const reopened = await context.newPage(); await reopened.goto('/'); await signIn(reopened, admin, true);
  await expect(reopened.locator('.status-banner').filter({ hasText: '2 opération(s)' })).toBeVisible();
  await context.setOffline(false);
  await reopened.getByRole('button', { name: 'Se reconnecter', exact: true }).click();
  const login = reopened.getByRole('dialog');
  await login.getByLabel('Nom d’utilisateur ou adresse e-mail', { exact: true }).fill(emailFor(admin));
  await login.getByLabel('Mot de passe', { exact: true }).fill(password);
  await login.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(reopened.locator('.status-banner').filter({ hasText: 'opération(s) en attente' })).toHaveCount(0, { timeout: 15000 });
  expect(server.receipts.size).toBe(2);
  expect(server.data.dailyManagerPoints).toMatchObject([{ total: 8000, sobebra: 8000, other: 0 }]);
  expect(server.data.managerLedger.filter(l => l.kind === 'sales')).toHaveLength(1);
  expect(server.data.debts.filter(d => d.kind === 'shortage')).toHaveLength(1);
  await reopened.reload();
  await reopened.getByRole('button', { name: 'Point de la journée', exact: true }).click();
  await expect(reopened.getByRole('dialog')).toContainText('Point de ce gérant validé');
});

test('works after closing and reopening offline, then synchronizes a dependent repayment and deposit', async ({ page, context }) => {
  const server = backend(); await server.attach(context);
  await page.goto('/'); await signIn(page); await ready(page);
  await context.setOffline(true); await sale(page);
  await expect(page.locator('.status-banner').filter({ hasText: '2 opération(s)' })).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: 'Dettes & manquants', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Rose Test' }).getByRole('button', { name: 'Régulariser', exact: true }).click();
  await page.getByLabel('Montant remboursé (FCFA)', { exact: true }).fill('2000');
  await page.getByRole('button', { name: 'Confirmer le remboursement', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Rose Test' })).toContainText('3 000 FCFA');
  await page.getByRole('navigation').getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await page.getByRole('button', { name: 'Enregistrer un dépôt', exact: true }).click();
  await page.getByLabel('Montant effectivement déposé (FCFA)', { exact: true }).fill('10000');
  await page.getByLabel('Référence / destinataire du dépôt', { exact: true }).fill('Reçu du promoteur');
  await page.getByRole('button', { name: 'Valider l’opération', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  expect(server.receipts.size).toBe(0);
  await page.close();
  const reopened = await context.newPage(); await reopened.goto('/');
  await expect(reopened.getByRole('button', { name: 'Déverrouiller hors connexion', exact: true })).toBeVisible();
  await signIn(reopened, admin, true);
  await expect(reopened.locator('.status-banner').filter({ hasText: '4 opération(s)' })).toBeVisible();
  await context.setOffline(false);
  await reopened.getByRole('button', { name: 'Se reconnecter', exact: true }).click();
  const dialog = reopened.getByRole('dialog');
  await dialog.getByLabel('Nom d’utilisateur ou adresse e-mail', { exact: true }).fill(emailFor(admin)); await dialog.getByLabel('Mot de passe', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(reopened.locator('.status-banner').filter({ hasText: 'opération(s) en attente' })).toHaveCount(0, { timeout: 15000 });
  expect(server.receipts.size).toBe(4); expect(server.data.sheets).toHaveLength(1);
  expect(server.data.debts[0].balance).toBe(3000);
  expect(server.data.managerLedger.find(e => e.kind === 'deposit')?.cashDelta).toBe(-10000);
});

test('new bottle inventories and a fine repayment survive offline reopening and synchronize in order',async({page,context})=>{
 const server=backend(true);await server.attach(context);await page.goto('/');await signIn(page);await ready(page);await context.setOffline(true);
 await page.getByRole('navigation').getByRole('button',{name:'Stock & inventaire',exact:true}).click();await page.getByRole('button',{name:'Approvisionner',exact:true}).click();let dialog=page.getByRole('dialog');
 await dialog.getByLabel('Quantité — casiers',{exact:true}).fill('2');await dialog.getByLabel('Fournisseur',{exact:true}).fill('Sobebra Cotonou');await dialog.getByRole('button', { name: 'Valider le stock', exact: true }).click();await expect(dialog).not.toBeVisible();
 await page.getByRole('button', { name: 'Faire un inventaire', exact: true }).click();dialog=page.getByRole('dialog');await dialog.getByLabel('Casier Test',{exact:true}).check();await dialog.getByLabel('Comptage Casier Test — casiers',{exact:true}).fill('8');await dialog.getByLabel('Comptage Casier Test — bouteilles',{exact:true}).fill('8');await dialog.getByLabel('Motif / observation',{exact:true}).fill('Comptage de fin de service');await expect(dialog).toContainText('88 vendu(s)');await dialog.getByRole('button', { name: 'Valider le stock', exact: true }).click();await expect(dialog).not.toBeVisible();
 await page.getByRole('navigation').getByRole('button',{name:'Punitions',exact:true}).click();await page.getByRole('button', { name: 'Proposer une punition', exact: true }).click();dialog=page.getByRole('dialog');await dialog.getByLabel('Type',{exact:true}).selectOption('fine');await dialog.getByLabel('Amende (FCFA)', { exact: true }).fill('2000');await dialog.getByLabel('Motif',{exact:true}).fill('Retard au service test');await dialog.getByRole('button', { name: 'Enregistrer la proposition', exact: true }).click();await expect(dialog).not.toBeVisible();
 await page.getByRole('row').filter({hasText:'Retard au service test'}).getByRole('button',{name:'Valider',exact:true}).click();
 await page.getByRole('navigation').getByRole('button', { name: 'Dettes & manquants', exact: true }).click();await page.getByRole('row').filter({hasText:'Retard au service test'}).getByRole('button', { name: 'Régulariser', exact: true }).click();await page.getByLabel('Montant remboursé (FCFA)', { exact: true }).fill('500');await page.getByRole('button', { name: 'Confirmer le remboursement', exact: true }).click();await expect(page.getByRole('dialog')).not.toBeVisible();
 await page.close();const reopened=await context.newPage();await reopened.goto('/');await signIn(reopened,admin,true);await expect(reopened.locator('.status-banner').filter({hasText:'5 opération(s)'})).toBeVisible();await context.setOffline(false);await reopened.getByRole('button',{name:'Se reconnecter',exact:true}).click();dialog=reopened.getByRole('dialog');await dialog.getByLabel('Nom d’utilisateur ou adresse e-mail', { exact: true }).fill(emailFor(admin));await dialog.getByLabel('Mot de passe', { exact: true }).fill(password);await dialog.getByRole('button',{name:'Se connecter',exact:true}).click();
 await expect(reopened.locator('.status-banner').filter({hasText:'opération(s) en attente'})).toHaveCount(0,{timeout:15000});expect(server.data.products[0].stock).toBe(200);expect(server.data.inventories?.[0].lines[0].sold).toBe(88);expect(server.data.debts[0].balance).toBe(1500);expect(server.receipts.size).toBe(5);
});

test('a delayed salary period and partial payment can be prepared offline and synchronized once',async({page,context})=>{
 const server=backend(true);await server.attach(context);await page.goto('/');await signIn(page);await ready(page);await context.setOffline(true);await page.getByRole('navigation').getByRole('button',{name:'Salaires',exact:true}).click();await page.getByLabel('Mois des salaires', { exact: true }).fill('2026-01');await page.getByRole('row').filter({hasText:'Rose Test'}).getByRole('button', { name: 'Ouvrir la période', exact: true }).click();
 await page.getByRole('button', { name: 'Ouvrir cette période', exact: true }).click();await page.getByRole('button', { name: 'Valider la période et la fiche de paie', exact: true }).click();await page.getByLabel('Montant versé (FCFA)', { exact: true }).fill('15000');await page.getByLabel('Date de paiement réelle', { exact: true }).fill('2026-02-05');await page.getByRole('button', { name: 'Confirmer le versement', exact: true }).click();await expect(page.locator('.payslip-print')).toContainText('APERÇU PROVISOIRE');await page.getByRole('button',{name:'Fermer',exact:true}).last().click();
 await context.setOffline(false);await expect(page.locator('.status-banner').filter({hasText:'opération(s) en attente'})).toHaveCount(0,{timeout:15000});expect(server.receipts.size).toBe(3);expect(server.data.salaryPayments).toHaveLength(1);expect(server.data.salaryPayments![0].amount).toBe(15000);expect(server.data.payPeriods![0].scheduledOn).toBe('2026-02-05');
});

test('a validation clicked during a background refresh waits and is saved once', async ({ page, context }) => {
  const server = backend(true); await server.attach(context);
  await page.goto('/'); await signIn(page); await ready(page);
  await page.getByRole('navigation').getByRole('button', { name: 'Punitions', exact: true }).click();
  await page.getByRole('button', { name: 'Proposer une punition', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Proposer une punition', exact: true });
  await form.getByLabel('Motif', { exact: true }).fill('Validation pendant actualisation');
  await form.getByRole('button', { name: 'Enregistrer la proposition', exact: true }).click();
  await expect(form).not.toBeVisible();
  await expect.poll(() => server.data.punishments?.length).toBe(1);
  await expect.poll(() => server.subscribers).toBe(1);
  const { started, release } = server.holdNextSnapshot();
  server.push();
  await started;
  const row = page.getByRole('row').filter({ hasText: 'Validation pendant actualisation' });
  try {
    await row.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Valider', exact: true })).toBeDisabled();
  } finally { release(); }
  await expect.poll(() => server.data.punishments?.[0].status).toBe('validated');
  await expect(row.locator('.badge')).toHaveText('Validée');
  expect([...server.receipts.values()].filter(c => c.type === 'punishment.validate')).toHaveLength(1);
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
});

test('an administrator sees the manager name on a proposal received over realtime', async ({ page, context, browser }) => {
  const server = backend(true); await server.attach(context);
  await page.goto('/'); await signIn(page);
  await page.getByRole('navigation').getByRole('button', { name: 'Punitions', exact: true }).click();
  const other = await browser.newContext(); await server.attach(other, manager);
  try {
    const managerPage = await other.newPage(); await managerPage.goto('/'); await signIn(managerPage, manager);
    await expect.poll(() => server.subscribers).toBe(2);
    await managerPage.getByRole('navigation').getByRole('button', { name: 'Punitions', exact: true }).click();
    await managerPage.getByRole('button', { name: 'Proposer une punition', exact: true }).click();
    await managerPage.getByLabel('Motif', { exact: true }).fill('Proposition du gérant en temps réel');
    await managerPage.getByRole('button', { name: 'Enregistrer la proposition', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: 'Proposition du gérant en temps réel' });
    await expect(row).toBeVisible();
    await expect(row.locator('td').nth(4)).toContainText('Gérant Test');
    await expect(managerPage.getByRole('button', { name: 'Valider', exact: true })).toHaveCount(0);
  } finally { await other.close(); }
});

test('an email draft survives a delayed account lookup without sending a change', async ({ page, context }) => {
  const server = backend(true); await server.attach(context);
  await page.goto('/'); await signIn(page); await ready(page);
  await page.getByRole('button', { name: 'Paramètres', exact: true }).click();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/auth/v1/user', async route => {
    await held;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: admin.id, email: emailFor(admin), aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }) });
  });
  const lookup = page.waitForRequest('**/auth/v1/user');
  await page.getByRole('button', { name: 'Mon compte', exact: true }).click();
  await lookup;
  const field = page.getByLabel('Nouvelle adresse e-mail', { exact: true });
  try { await field.fill('draft-not-sent@test.example'); } finally { release(); }
  await expect(page.getByText(`Adresse actuelle : ${emailFor(admin)}`, { exact: true })).toBeVisible();
  await expect(field).toHaveValue('draft-not-sent@test.example');
  expect(server.receipts.size).toBe(0);
});

test('a lost response is retried once and a refusal blocks later operations visibly', async ({ page, context }) => {
  const server = backend(); await server.attach(context);
  await page.goto('/'); await signIn(page); await ready(page);
  server.loseResponse(); await sale(page);
  // Realtime also asks for a refresh; the persisted request is replayed automatically.
  await expect.poll(() => server.receipts.size).toBe(2);
  await expect(page.locator('.status-banner').filter({ hasText: 'opération(s) en attente' })).toHaveCount(0, { timeout: 15000 });
  expect(server.receipts.size).toBe(2); expect(server.data.sheets).toHaveLength(1);
  await context.setOffline(true);
  await page.getByRole('navigation').getByRole('button', { name: 'Compte du gérant', exact: true }).click();
  await page.getByRole('button', { name: 'Enregistrer un dépôt', exact: true }).click();
  await page.getByLabel('Montant effectivement déposé (FCFA)', { exact: true }).fill('1000');
  await page.getByLabel('Référence / destinataire du dépôt', { exact: true }).fill('Dépôt à vérifier');
  await page.getByRole('button', { name: 'Valider l’opération', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.getByRole('button', { name: 'Inventaire en valeur', exact: true }).click();
  await page.getByLabel('Valeur de vente réellement comptée (FCFA)', { exact: true }).fill('0');
  await page.getByLabel('Référence / observation', { exact: true }).fill('Comptage après dépôt');
  await page.getByRole('button', { name: 'Enregistrer le comptage', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  server.reject(); await context.setOffline(false);
  await expect(page.locator('.error-banner')).toContainText('Journée déjà clôturée');
  await page.getByRole('button', { name: 'Vérifier', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Dépôt au promoteur');
  await expect(page.getByRole('dialog')).toContainText('Journée déjà clôturée');
  expect(server.receipts.size).toBe(2);
  expect(server.data.managerInventories).toHaveLength(0);
  await page.getByRole('button', { name: 'Retirer cette opération refusée', exact: true }).click();
  await page.getByRole('button', { name: 'Synchroniser maintenant', exact: true }).click();
  await expect.poll(() => server.data.managerInventories.length).toBe(1);
  expect(server.data.managerLedger.filter(e => e.kind === 'deposit')).toHaveLength(0);
});

test('a refused request can be retried with its original identity after the server is corrected', async ({ page, context }) => {
  const server = backend(); await server.attach(context);
  const requests: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/apply_command')) requests.push(request.postDataJSON().p_id); });
  await page.goto('/'); await signIn(page); await ready(page);
  server.reject(); await sale(page,false);
  await expect(page.locator('.error-banner')).toContainText('Journée déjà clôturée');
  await page.getByRole('button', { name: 'Vérifier', exact: true }).click();
  await page.getByRole('button', { name: 'Réessayer cette opération', exact: true }).click();
  await expect.poll(() => server.data.sheets.length).toBe(1);
  await expect(page.locator('.status-banner').filter({ hasText: 'opération(s) en attente' })).toHaveCount(0);
  expect(requests.length).toBeGreaterThanOrEqual(2);
  expect(new Set(requests).size).toBe(1);
  expect(server.receipts.size).toBe(1);
});

test('an old installation recovers queued work even when logout removed its cached snapshot', async ({ page, context }) => {
  const server = backend(); await server.attach(context);
  await page.goto('/'); await signIn(page); await ready(page);
  await context.setOffline(true); await sale(page);
  await page.getByRole('navigation').getByRole('button', { name: 'Dettes & manquants', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Rose Test' }).getByRole('button', { name: 'Régulariser', exact: true }).click();
  await page.getByLabel('Montant remboursé (FCFA)', { exact: true }).fill('1000');
  await page.getByRole('button', { name: 'Confirmer le remboursement', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.evaluate(async () => {
    // Reproduce the previous release's logout: keep the encrypted outbox only.
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('comptoir-v1'); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(['snapshots', 'access'], 'readwrite');
      transaction.objectStore('snapshots').clear(); transaction.objectStore('access').clear();
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
    });
    database.close(); sessionStorage.clear();
  });
  await context.setOffline(false); await page.reload(); await signIn(page);
  await expect.poll(() => server.receipts.size).toBe(3);
  await expect(page.locator('.status-banner').filter({ hasText: 'opération(s) en attente' })).toHaveCount(0);
  expect(server.data.sheets).toHaveLength(1);
  expect(server.data.debts[0].balance).toBe(4000);
});

test('two users receive updates over realtime without reloading, and the manager keeps restricted rights', async ({ browser }) => {
  const server = backend();
  const a = await browser.newContext(); const m = await browser.newContext();
  await server.attach(a, admin); await server.attach(m, manager);
  const adminPage = await a.newPage(); const managerPage = await m.newPage();
  try {
    await adminPage.goto('/'); await signIn(adminPage, admin);
    await managerPage.goto('/'); await signIn(managerPage, manager);
    await expect.poll(() => server.subscribers).toBe(2);
    await managerPage.getByRole('navigation').getByRole('button', { name: 'Personnel', exact: true }).click();
    await adminPage.getByRole('navigation').getByRole('button', { name: 'Personnel', exact: true }).click();
    await adminPage.getByRole('button', { name: 'Ajouter une serveuse', exact: true }).click();
    await adminPage.getByLabel('Nom et prénoms', { exact: true }).fill('Aminata Simultanée');
    await adminPage.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(managerPage.getByRole('heading', { name: 'Aminata Simultanée' })).toBeVisible({ timeout: 10000 });
    await expect(managerPage.getByRole('button', { name: 'Paramètres', exact: true })).toHaveCount(0);
    await managerPage.getByRole('navigation').getByRole('button', { name: 'Stock & inventaire', exact: true }).click();
    await expect(managerPage.getByRole('button', { name: 'Approvisionner', exact: true })).toHaveCount(0);
    // Two managers may both record a take for the same server on the same date.
    await a.setOffline(true); await m.setOffline(true);
    await adminPage.getByRole('button', { name: 'Comptoir, accueil', exact: true }).click();
    await managerPage.getByRole('button', { name: 'Comptoir, accueil', exact: true }).click();
    await sale(adminPage,false); await sale(managerPage,false);
    await a.setOffline(false);
    await expect.poll(() => server.data.sheets.length).toBe(1);
    await m.setOffline(false);
    await expect.poll(() => server.data.sheets.length).toBe(2);
    expect(new Set(server.data.sheets.map(s=>s.managerId)).size).toBe(2);
    await expect(managerPage.locator('.status-banner').filter({ hasText: 'opération(s) en attente' })).toHaveCount(0);
  } finally { await a.close(); await m.close(); }
});
