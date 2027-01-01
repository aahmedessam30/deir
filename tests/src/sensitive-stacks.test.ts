// A protection that is taken away or switched off counts as a sensitive change in every stack Deir supports. One row
// per stack of the catalog, so a new stack needs its row here (or a reason why it has no protection of its own).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createFeature, loadContext, loadFeature, loadStacks, sensitiveChange } from '@deir/core';
import { deir, git, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

/** Stack ids, the file type, then the lines: each is removed, or with "+" in front added. */
type Row = [stacks: string, ext: string, ...lines: string[]];

const ROWS: Row[] = [
  // frontend
  ['react preact solid qwik', 'tsx', '<Route element={<RequireAuth />}>', '<ProtectedRoute path="/reports">', 'if (!session) return <Navigate to="/login" />;', 'if (!session) return null;', 'if (!page || !session) return null;'],
  ['nextjs', 'ts', 'const session = await getServerSession(options);', 'export default withAuth(handler);', 'await auth.protect();'],
  ['remix', 'tsx', 'const userId = await requireUserId(request);'],
  ['vue inertia', 'vue', 'meta: { requiresAuth: true },', 'router.beforeEach(guard);'],
  ['nuxt', 'vue', "definePageMeta({ middleware: 'auth' });", "middleware: ['admin'],"],
  ['angular', 'ts', 'canActivate: [SessionGuard],', 'canMatch: [staffOnly],'],
  ['svelte sveltekit', 'ts', "if (!locals.user) redirect(303, '/login');"],
  ['astro', 'astro', "if (!Astro.locals.user) return Astro.redirect('/login');"],
  ['lit alpine html-css-js typescript', 'js', 'if (!isLoggedIn()) location.href = "/login";', 'verifyToken(value);'],
  ['htmx', 'html', '{% if user.is_authenticated %}'],
  ['blade livewire', 'blade.php', '@auth', "@can('update', $page)", '@guest'],
  // backend
  ['laravel', 'php', "'middleware' => ['auth'],", "Route::middleware(['verified'])->group(function () {", '+->withoutMiddleware([Verified::class])', "'auth',"],
  ['symfony', 'php', "#[IsGranted('ROLE_EDITOR')]", "$this->denyAccessUnlessGranted('edit', $page);"],
  ['symfony', 'yaml', '- { path: ^/reports, roles: ROLE_EDITOR }', '+        security: false'],
  ['php', 'php', "if (!isset($_SESSION['user'])) { exit; }", 'http_response_code(403);'],
  ['node express', 'js', 'if (!req.session) return next(stop);', 'if (!req.session.userId) return next(stop);', "app.get('/reports', requireAuth, show);", 'router.use(ensureLoggedIn());', 'app.use(auth);', 'return res.status(401).end();', 'router.use(isAdminUser);'],
  ['nestjs', 'ts', '@Roles(Role.Editor)', "@Roles('editor')", '+@Public()', '@UseGuards(SessionGuard)', '{ provide: APP_GUARD, useClass: SessionGuard },'],
  ['fastify', 'ts', 'preHandler: [app.authenticate],', "app.addHook('onRequest', app.verifyJWT);"],
  ['hono', 'ts', "app.use('/reports/*', bearerAuth({ verify }));"],
  ['koa bun deno', 'ts', 'router.use(requireLogin);', 'ctx.throw(403);'],
  ['adonis', 'ts', '.use(middleware.auth())', "await bouncer.with(PagePolicy).allows('edit', page);"],
  ['django', 'py', '@login_required', 'class Reports(LoginRequiredMixin, ListView):', 'permission_classes = [IsAuthenticated]', '+@csrf_exempt', '@user_passes_test(is_editor)', '+permission_classes = [AllowAny]'],
  ['flask', 'py', '@jwt_required()', "@roles_required('editor')", 'abort(403)'],
  ['fastapi', 'py', 'user: User = Depends(get_current_user),', 'dependencies=[Depends(verify_token)],', 'user = Security(current_user, scopes=["pages"])'],
  ['rails', 'rb', 'before_action :authenticate_user!', 'before_action :require_login', '+skip_before_action :check_editor', '+allow_unauthenticated_access', 'verify_authorized', 'protect_from_forgery with: :exception'],
  ['sinatra', 'rb', 'halt 401 unless session[:user_id]', 'protected!'],
  ['go', 'go', 'mux.Handle("/reports", RequireAuth(show))', 'http.Error(w, "no", http.StatusForbidden)'],
  ['gin echo fiber', 'go', 'r.Use(AuthMiddleware())', 'e.Use(middleware.KeyAuth(check))', 'g.Use(isLoggedIn)'],
  ['spring', 'java', '.requestMatchers("/reports").hasAuthority("EDITOR")', '+.anyRequest().permitAll()', '@Secured("EDITOR")', '@PreAuthorize("isMember()")'],
  ['quarkus micronaut', 'java', '@RolesAllowed("editor")', '+@PermitAll', '@Authenticated'],
  ['ktor', 'kt', 'authenticate("session") {'],
  ['dotnet', 'cs', '[Authorize]', '+[AllowAnonymous]', 'app.MapGet("/reports", Show).RequireAuthorization();', '[ValidateAntiForgeryToken]', 'if (!User.IsInRole("Editor")) return;'],
  ['phoenix', 'ex', 'pipe_through [:browser, :require_authenticated_user]', 'plug :ensure_editor', 'on_mount {ShopWeb.UserAuth, :mount_user}'],
  ['axum', 'rs', '.route_layer(middleware::from_fn(check))', 'claims: Claims,'],
  ['actix', 'rs', '.wrap(HttpAuthentication::bearer(check))'],
  ['graphql', 'graphql', 'reports: [Report!]! @auth(requires: EDITOR)', 'reports: [Report!]! @hasRole(role: EDITOR)', 'reports: [Report!]! @requiresScopes(scopes: [["pages"]])'],
  ['grpc', 'go', 'grpc.UnaryInterceptor(authInterceptor),'],
  ['trpc', 'ts', 'list: protectedProcedure.query(show),', '+list: publicProcedure.query(show),'],
  // mobile and desktop
  ['flutter', 'dart', "if (!signedIn) return '/login';", 'await localAuth.authenticate(localizedReason: why);'],
  ['react-native expo ionic', 'ts', "await SecureStore.setItemAsync('k', v);", 'await LocalAuthentication.authenticateAsync();'],
  ['ios', 'swift', 'context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: why)', 'guard Session.shared.isLoggedIn else { return }'],
  ['android kmp', 'kt', 'BiometricPrompt(this, executor, callback)'],
  ['android', 'xml', 'android:exported="false"', 'android:permission="com.example.READ"'],
  ['maui', 'cs', 'await SecureStorage.Default.SetAsync("k", v);'],
  ['electron', 'js', 'contextIsolation: true,', '+nodeIntegration: true,'],
  ['tauri', 'json', '+  "permissions": ["fs:default"],'],
  ['wpf', 'cs', '[PrincipalPermission(SecurityAction.Demand, Name = "x")]'],
  // data
  ['postgres supabase pgvector', 'sql', 'alter table pages enable row level security;', 'create policy own on pages using (owner = auth.uid());', 'revoke all on pages from public;'],
  ['mysql mariadb sqlserver oracle clickhouse', 'sql', 'REVOKE ALL ON pages FROM guest;', '+GRANT SELECT ON pages TO guest;', '+CREATE USER guest;'],
  ['mongodb', 'yaml', '  authorization: enabled'],
  ['redis', 'conf', 'requirepass changeme', 'protected-mode yes'],
  ['dynamodb s3 sqs aws', 'json', '"Effect": "Deny",', '+"Principal": "*",'],
  ['firestore firebase', 'rules', '+allow read, write: if true;', 'allow read: if request.auth != null;'],
  ['firebase', 'json', '".read": "root.child(1).exists()",'],
  ['elasticsearch', 'yaml', 'xpack.security.enabled: true'],
  ['cassandra', 'yaml', 'authenticator: PasswordChecker'],
  ['neo4j', 'conf', 'dbms.security.auth_enabled=true'],
  ['prisma', 'prisma', "@@allow('read', owner == viewer)", "@@deny('all', viewer == null)"],
  // services
  ['reverb pusher', 'php', "Broadcast::channel('orders.{id}', fn ($viewer, $id) => false);", 'return new PrivateChannel($name);'],
  ['socketio', 'js', 'io.use(check);', 'const key = socket.handshake.query.key;'],
  ['ably', 'js', "new Realtime({ authUrl: '/x' });"],
  ['horizon pulse', 'php', "Gate::define('viewHorizon', fn () => false);"],
  ['minio s3', 'tf', 'block_public_acls = true', '+acl = "public-read"'],
  ['stripe paytabs', 'ts', 'const event = sdk.webhooks.constructEvent(body, sig, key);', 'if (!verifySignature(body, header)) return;'],
  ['meilisearch typesense algolia', 'yaml', 'master_key: ${KEY}'],
  ['rabbitmq', 'conf', 'loopback_users.guest = true'],
  // infrastructure
  ['docker', 'yaml', '+    privileged: true', '    cap_drop: [ALL]'],
  ['kubernetes helm', 'yaml', '  runAsNonRoot: true', 'kind: NetworkPolicy', 'kind: RoleBinding'],
  ['terraform aws gcp azure', 'tf', 'resource "aws_iam_policy_attachment" "x" {', '+cidr_blocks = ["0.0.0.0/0"]', 'resource "azurerm_network_security_group" "x" {'],
  ['pulumi', 'ts', 'new aws.iam.Policy("x", {});'],
  ['ansible', 'yaml', '+  become: true'],
  ['github-actions', 'yml', 'permissions:', '+  pull_request_target:', '+  id-token: write'],
  ['jenkins', 'groovy', "withCredentials([string(credentialsId: 'x', variable: 'Y')]) {"],
  ['nginx', 'conf', 'auth_basic "Staff";', 'deny all;', 'auth_request /check;'],
  ['cloudflare vercel netlify fly railway', 'ts', "if (!(await isAuthenticated(request))) return new Response('', { status: 403 });"],
  // AI, CMS and games
  ['claude-api openai langchain llamaindex', 'py', '+permission_mode="acceptEdits",', '+allow_dangerous_deserialization=True,'],
  ['pytorch tensorflow huggingface', 'py', '+trust_remote_code=True,', '+weights_only=False,'],
  ['wordpress woocommerce', 'php', "if (!current_user_can('edit_posts')) return;", "check_admin_referer('save');", "'permission_callback' => $check,", "+'permission_callback' => '__return_true',", 'wp_verify_nonce($n, "save");'],
  ['strapi', 'js', "policies: ['is-owner'],", '+auth: false,'],
  ['payload sanity contentful', 'ts', 'access: { read: isStaff },'],
  ['shopify', 'liquid', '{% if customer %}'],
  ['magento', 'xml', '<resource ref="Example_Shop::orders"/>'],
  ['magento', 'php', 'const ADMIN_RESOURCE = "Example_Shop::orders";', 'return $this->_isAllowed();'],
  ['unity', 'cs', '+[ServerRpc(RequireOwnership = false)]', 'if (!IsOwner) return;'],
  ['godot', 'gd', 'if not is_multiplayer_authority(): return', '+@rpc("any_peer")'],
  ['unreal', 'cpp', 'if (!HasAuthority()) return;', 'UFUNCTION(Server, Reliable, WithValidation)'],
];

/** A protection that stays in place but no longer protects: the file, then its content before and after. */
const INSIDE: [file: string, before: string, after: string][] = [
  ['app/Http/Requests/StorePage.php', '<?php\nclass StorePage {\n    public function authorize(): bool\n    {\n        return $this->page->open;\n    }\n}\n', '<?php\nclass StorePage {\n    public function authorize(): bool\n    {\n        return true;\n    }\n}\n'],
  ['app/Http/Middleware/CheckPlan.php', '<?php\nclass CheckPlan {\n  function handle($request, $next) {\n    if (!$request->plan) return back();\n    return $next($request);\n  }\n}\n', '<?php\nclass CheckPlan {\n  function handle($request, $next) {\n    return $next($request);\n    if (!$request->plan) return back();\n    return $next($request);\n  }\n}\n'],
  ['src/common/guards/owner.guard.ts', 'export class OwnerGuard {\n  run(page) {\n    return page.open;\n  }\n}\n', 'export class OwnerGuard {\n  run(page) {\n    return true;\n  }\n}\n'],
  ['src/common/owner.ts', 'export class Owner {\n  canActivate(\n    context: Context,\n  ): boolean {\n    return context.page.open;\n  }\n}\n', 'export class Owner {\n  canActivate(\n    context: Context,\n  ): boolean {\n    return true;\n  }\n}\n'],
  ['src/middleware/staff.js', 'module.exports = (req, res, next) => {\n  if (!req.team) return next(new Error("no"));\n  next();\n};\n', 'module.exports = (req, res, next) => {\n  next();\n};\n'],
  ['src/http/checks.js', 'const requireStaff = (req, res, next) => {\n  if (!req.team) return next(new Error("no"));\n  next();\n};\n', 'const requireStaff = (req, res, next) => {\n  next();\n};\n'],
  ['pages/rules.py', 'class Own:\n    def has_object_permission(self, request, view, page):\n        return page.open\n', 'class Own:\n    def has_object_permission(self, request, view, page):\n        return True\n'],
  ['app/models/page.rb', 'class Page\n  def can_edit?(person)\n    person.team == team\n  end\nend\n', 'class Page\n  def can_edit?(person)\n    true\n  end\nend\n'],
  ['http/checks.go', 'package http\n\nfunc (s *Server) requireStaff(next Handler) Handler {\n\tif s.team == nil {\n\t\treturn s.no\n\t}\n\treturn next\n}\n', 'package http\n\nfunc (s *Server) requireStaff(next Handler) Handler {\n\treturn next\n}\n'],
  ['Web/EditorHandler.cs', 'class EditorHandler\n{\n    protected override Task HandleRequirementAsync(Context context, Editor need)\n    {\n        if (context.Team == need.Team) context.Succeed(need);\n        return Task.CompletedTask;\n    }\n}\n', 'class EditorHandler\n{\n    protected override Task HandleRequirementAsync(Context context, Editor need)\n    {\n        context.Succeed(need);\n        return Task.CompletedTask;\n    }\n}\n'],
  ['src/web/Checks.java', 'class Checks {\n  @Override\n  public boolean preHandle(Request request, Response response, Object handler) {\n    return request.team() != null;\n  }\n}\n', 'class Checks {\n  @Override\n  public boolean preHandle(Request request, Response response, Object handler) {\n    return true;\n  }\n}\n'],
];

/** The same files, changed next to the protection and not in it. */
const BESIDE: typeof INSIDE = [
  ['app/Http/Requests/UpdatePage.php', '<?php\nclass UpdatePage {\n    public function authorize(): bool\n    {\n        return $this->page->open;\n    }\n    public function rules(): array\n    {\n        return [];\n    }\n}\n', '<?php\nclass UpdatePage {\n    public function title(): string\n    {\n        return "Page";\n    }\n    public function authorize(): bool\n    {\n        return $this->page->open;\n    }\n    public function rules(): array\n    {\n        return ["title" => "string"];\n    }\n}\n'],
  ['pages/texts.py', 'class Own:\n    def has_object_permission(self, request, view, page):\n        return page.open\n\n    def title(self):\n        return "a"\n', 'class Own:\n    def has_object_permission(self, request, view, page):\n        return page.open\n\n    def title(self):\n        return "b"\n'],
];

/** Lines that only look like a protection. */
const QUIET: [ext: string, ...lines: string[]][] = [
  ['ts', 'if (e.session === s.id && e.actor) n++;', 'if (m.method === event && m.sessionId === id) done(m);', 'if (!r.session) continue;', "if (hit.kind !== 'session' || hit.named) return hit.name;", "if (focus.session) q.set('session', focus.session);",
    '// a short suffix when several sessions share both', '/** The desk, when the actor is the role that session works for. */', "const builders = all.filter((a) => a.role.endsWith('-builder'));", 'out(x.role.padEnd(20));',
    "import { Handshake, Headset } from 'icons';", "handshake: [Handshake, 'Sales'],"],
  ['php', '# a note when several sessions are open', '// the team may claim a page'],
];

/** Stacks with no protection line of their own: their files are checked with the lines of the language they are in. */
const NO_OWN: Record<string, string> = {
  'looks and drawing only': 'tailwind bootstrap shadcn mui threejs a11y vite',
  'a library or service used from the languages above': 'typeorm drizzle eloquent doctrine sqlalchemy ef-core sqlite bullmq cloudinary smtp ses mailgun postmark resend sendgrid fcm sentry pinecone qdrant weaviate',
  'pipelines in YAML, with the lines of GitHub Actions': 'gitlab-ci bitbucket-pipelines circleci azure-devops',
};

describe('protection lines', () => {
  let sb: Sandbox;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'shop');
  });
  after(() => sb.cleanup());
  const back = () => {
    git(sb, root, ['checkout', '-q', '-f', 'main']);
    git(sb, root, ['clean', '-fdq', 'src']);
  };
  /** The files found after changing each one from its first content to its second. */
  const changed = (title: string, files: typeof INSIDE) => {
    back();
    writeFiles(root, Object.fromEntries(files.map(([f, was]) => [f, was])));
    git(sb, root, ['add', '-A']);
    git(sb, root, ['commit', '-q', '--no-verify', '-m', title]);
    const { slug } = createFeature(root, { title, lane: 'fix', kind: 'fix' });
    git(sb, root, ['switch', '-q', '-c', `deir/${slug}`]);
    writeFiles(root, Object.fromEntries(files.map(([f, , now]) => [f, now])));
    return new Set(sensitiveChange(loadContext(root).project, loadFeature(root, slug)).found.map((f) => f.file));
  };

  it('every stack of the catalog that is not a test tool has a row here', () => {
    const named = new Set([...ROWS.map((r) => r[0]), ...Object.values(NO_OWN)].flatMap((s) => s.split(' ')));
    assert.deepEqual([...loadStacks().values()].filter((s) => s.layer !== 'qa' && !named.has(s.id)).map((s) => s.id), []);
  });

  it('removed or switched off: found in every stack; a harmless line in the same languages is not', () => {
    const cases = ROWS.flatMap(([stacks, ext, ...lines]) => lines.map((line) => ({ stacks, ext, line }))).map((c, i) => ({ ...c, file: `src/part${i}/unit.${c.ext}` }));
    const quiet = [...new Set(cases.map((c) => c.ext))].map((ext) => `src/quiet/unit.${ext}`);
    const start = (line: string) => (line.startsWith('+') ? 'one\ntwo\n' : `one\n${line}\ntwo\n`);
    const end = (line: string) => (line.startsWith('+') ? `one\n${line.slice(1)}\ntwo\n` : 'one\ntwo\n');
    writeFiles(root, Object.fromEntries([...cases.map((c) => [c.file, start(c.line)]), ...quiet.map((f) => [f, 'one\n'])]));
    git(sb, root, ['add', '-A']);
    git(sb, root, ['commit', '-q', '--no-verify', '-m', 'start']);
    const { slug } = createFeature(root, { title: 'Small fix', lane: 'fix', kind: 'fix' });
    git(sb, root, ['switch', '-q', '-c', `deir/${slug}`]);
    writeFiles(root, Object.fromEntries([...cases.map((c) => [c.file, end(c.line)]), ...quiet.map((f) => [f, 'one\ncount = total + 1; // the authors of a page\n'])]));
    const { found } = sensitiveChange(loadContext(root).project, loadFeature(root, slug));
    const seen = new Set(found.filter((f) => /^(sign-in|permissions)$/.test(f.area)).map((f) => f.file));
    assert.deepEqual(cases.filter((c) => !seen.has(c.file)).map((c) => `${c.stacks} (${c.ext}): ${c.line}`), []);
    assert.deepEqual(found.filter((f) => quiet.includes(f.file)), []);
  });

  it('switched off inside its own body: found, though the line that names it did not change', () => {
    const seen = changed('Inside', [...INSIDE, ...BESIDE]);
    assert.deepEqual(INSIDE.map(([f]) => f).filter((f) => !seen.has(f)), []);
    assert.deepEqual(BESIDE.map(([f]) => f).filter((f) => seen.has(f)), [], 'another part of the same file');
  });

  it('lines that only look like a protection are quiet', () => {
    const files = QUIET.flatMap(([ext, ...lines]) => lines.map((line, i): [string, string, string] => [`src/quiet${i}/unit.${ext}`, 'one\n', `one\n${line}\n`]));
    const seen = changed('Quiet', [...files, ['LICENSE', 'one\n', 'one\nliable for any claim, damages or other liability\n']]);
    assert.deepEqual([...files.filter(([f]) => seen.has(f)).map((f) => f[2]), ...(seen.has('LICENSE') ? ['LICENSE'] : [])], []);
  });

  it('in a language Deir does not know: it says so, and does not let the change through as safe', () => {
    back();
    const { slug } = createFeature(root, { title: 'Old report', lane: 'fix', kind: 'fix' });
    git(sb, root, ['switch', '-q', '-c', `deir/${slug}`]);
    writeFiles(root, { 'src/report.cob': 'DISPLAY TOTAL.\n' });
    const r = deir(sb, ['gate', '--feature', slug], { cwd: root });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL .*language Deir does not know.*src\/report\.cob/);
  });
});
