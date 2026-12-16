import path from 'node:path';
import { mkdir as localMkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { workspaceFs, workspaceHome, containerMode } from './execution-backend.mjs';
const { mkdir, readdir, rmdir, stat } = workspaceFs;
import os from 'node:os';
import { QueryEngine, WebRepl } from './core-runtime.mjs';
import { ProjectsStore, projectKey, summarizeProjects } from './projects-store.mjs';

export function createWorkspaceRuntimeManager(options) {
  const projectRoot = path.resolve(options.projectRoot || process.cwd());
  const workspaceRoot = path.resolve(options.workspaceRoot || path.join(projectRoot, 'workspace'));
  const registryFile = path.resolve(options.registryFile || path.join(projectRoot, '.neoctl-web', 'session-workspaces.json'));
  const registry = new SessionWorkspaceRegistry(registryFile, workspaceRoot);
  // Per user in isolation mode (beside that user's registry), per data root otherwise.
  const projects = new ProjectsStore(path.resolve(options.projectsFile || path.join(path.dirname(registryFile), 'projects.json')));
  /** A default timestamp directory directly under workspaceRoot (reserveWorkspace): the model's scratch space, no project. */
  const isScratchDirectory = (dir) => {
    const resolved = path.resolve(String(dir || ''));
    return projectKey(path.dirname(resolved)) === projectKey(workspaceRoot) && /^\d{12}$/.test(path.basename(resolved));
  };
  // Registry writes for a new session wait for its first write: a session nobody sends anything to leaves nothing.
  const onSessionMaterialized = ({ sessionId, cwd, workspacePaths }) => {
    if (!sessionId || !cwd) return;
    const resolved = path.resolve(cwd);
    void registry.set(sessionId, resolved, { materialized: !pendingWorkspacePaths.has(resolved), workspacePaths }).catch(() => undefined);
  };
  const isWritten = (engine) => engine?.isSessionWritten?.() !== false;
  const projectFailure = (error) => workspaceFailure('PROJECT_INVALID', error);
  const resolveProjectInput = async (value, current) => {
    const raw = String(value ?? '').trim().replace(/^["']|["']$/g, '');
    if (!raw || !path.isAbsolute(raw)) throw new Error('project must be an absolute directory');
    return validateWorkspaceDirectory(resolveWorkspaceInput(raw, current));
  };
  const maxSubscribers = positiveNumber(process.env.NEO_SESSION_MAX_SUBSCRIBERS, 32);
  const claimedWorkspacePaths = new Set();
  const pendingWorkspacePaths = new Set();
  let claimedWorkspacePathsLoaded = false;
  let workspaceAllocationQueue = Promise.resolve();

  const withWorkspaceAllocationLock = (operation) => {
    const result = workspaceAllocationQueue.then(operation, operation);
    workspaceAllocationQueue = result.then(() => undefined, () => undefined);
    return result;
  };

  const loadClaimedWorkspacePaths = async () => {
    if (claimedWorkspacePathsLoaded) return;
    for (const cwd of await registry.paths()) claimedWorkspacePaths.add(cwd);
    claimedWorkspacePathsLoaded = true;
  };

  const reserveWorkspacePath = () => withWorkspaceAllocationLock(async () => {
    await loadClaimedWorkspacePaths();
    const candidate = await reserveWorkspace(workspaceRoot, claimedWorkspacePaths);
    pendingWorkspacePaths.add(candidate);
    return candidate;
  });

  const materializeWorkspacePath = (candidate) => withWorkspaceAllocationLock(async () => {
    await loadClaimedWorkspacePaths();
    const cwd = await materializeWorkspace(workspaceRoot, candidate, claimedWorkspacePaths);
    pendingWorkspacePaths.delete(candidate);
    return cwd;
  });

  const clearPendingMove = async (sessionId) => {
    const entry = await registry.entry(sessionId);
    if (entry?.pendingMove) await registry.set(sessionId, entry.cwd, { pendingMove: null });
  };

  const markCwdNoticeConsumed = async (sessionId) => {
    const entry = await registry.entry(sessionId);
    if (entry?.cwdNoticePending) await registry.set(sessionId, entry.cwd, { ...entry, cwdNoticePending: false });
  };

  class WorkspaceWebRepl extends WebRepl {
    replCommandsEnabled = false;
    syncScheduled = false;
    scopeMutation = Promise.resolve();

    subscribe(res, _clientInfo, ...viewOptions) {
      if (this.subscribers.size >= maxSubscribers) {
        res.writeHead(503, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Retry-After': '30',
        });
        res.end('too many live viewers for this session');
        return;
      }
      // Async in core (a subagent view is prepared with async reads): return it so failures reach the request handler.
      return super.subscribe(res, undefined, ...viewOptions);
    }

    snapshot(includeCatalog = false) {
      const snapshot = super.snapshot(includeCatalog);
      return {
        ...snapshot,
        ...(snapshot.catalog ? { catalog: { ...snapshot.catalog, commands: [] } } : {}),
        cwd: currentEngineCwd(this.runtime.engine, projectRoot),
        workspacePaths: this.runtime.engine.getWorkspacePaths(),
      };
    }

    async submit(text, attachments = []) {
      if (this.isDemo?.() || (!String(text || '').trim() && attachments.length === 0)) return super.submit(text, attachments);
      await this.applyPendingMoveBeforeTurn().catch(() => undefined);
      await this.materializeCurrentWorkspace();
      return super.submit(text, attachments);
    }

    workspaceScope() {
      return { ok: true, paths: this.runtime.engine.getWorkspacePaths() };
    }

    updateWorkspaceScope(value, remove = false) {
      const engine = this.runtime.engine;
      const operation = this.scopeMutation.then(async () => {
        if (this.busy || engine !== this.runtime.engine) return workspaceFailure('CWD_UPDATE_BLOCKED', new Error('当前无法修改工作区范围'));
        try {
          if (!String(value || '').trim()) throw new Error('请选择路径');
          const current = currentEngineCwd(engine, projectRoot);
          const target = resolveWorkspaceInput(value, current);
          if (!remove) await validateWorkspaceDirectory(target);
          const previous = engine.getWorkspacePaths();
          const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
          const paths = remove ? previous.filter(item => key(item) !== key(target))
            : previous.some(item => key(item) === key(target)) ? previous : [...previous, target];
          if (this.busy || engine !== this.runtime.engine) throw new Error('当前无法修改工作区范围');
          const id = engine.snapshot().session?.sessionId;
          if (!id) throw new Error('session transcripts are disabled');
          await engine.updateWorkspacePaths(paths, async normalized => { if (isWritten(engine)) await registry.set(id, currentEngineCwd(engine, projectRoot), { workspacePaths: normalized }); });
          await this.refreshSessionView();
          return { ok: true, paths, cwd: currentEngineCwd(engine, projectRoot) };
        } catch (error) { return workspaceFailure('CWD_UPDATE_FAILED', error); }
      });
      this.scopeMutation = operation.catch(() => undefined);
      return operation;
    }

    async browseWorkspace(value) {
      try {
        return { ok: true, ...(await browseWorkspace(value, currentEngineCwd(this.runtime.engine, projectRoot))) };
      } catch (error) {
        return workspaceFailure('CWD_INVALID', error);
      }
    }

    async createWorkspaceDirectory(value) {
      try {
        const current = currentEngineCwd(this.runtime.engine, projectRoot);
        const target = resolveWorkspaceInput(value, current);
        await mkdir(target, { recursive: true });
        return { ok: true, ...(await browseWorkspace(target, current)) };
      } catch (error) {
        return workspaceFailure('CWD_CREATE_FAILED', error);
      }
    }

    async deleteWorkspaceDirectory(value) {
      try {
        const current = currentEngineCwd(this.runtime.engine, projectRoot);
        const target = resolveWorkspaceInput(value, current);
        const root = path.parse(target).root;
        if (target === root || isSameOrAncestor(target, current)) throw new Error('当前工作目录及其上级目录不能删除');
        await rmdir(target);
        return { ok: true, ...(await browseWorkspace(path.dirname(target), current)) };
      } catch (error) {
        return workspaceFailure('CWD_DELETE_FAILED', error);
      }
    }

    async changeWorkspace(value) {
      if (this.busy) return { ok: false, errorCode: 'CWD_UPDATE_BLOCKED', error: '模型回答期间不能切换工作目录' };
      try {
        const previous = currentEngineCwd(this.runtime.engine, projectRoot);
        const cwd = await validateWorkspaceDirectory(resolveWorkspaceInput(value, previous));
        if (cwd === previous) return { ok: true, cwd, unchanged: true };
        const snapshot = this.runtime.engine.snapshot().session;
        if (!snapshot) throw new Error('session transcripts are disabled');
        const history = await this.switchPrimaryWorkspace(snapshot.sessionId, previous, cwd, [cwd]);
        return { ok: true, cwd, history };
      } catch (error) {
        return workspaceFailure('CWD_UPDATE_FAILED', error);
      }
    }

    /**
     * Gives the current session another primary directory: a written session records it at once (registry and a
     * new transcript record; the latest record wins), a new one when it is first written. Returns the cwd history.
     */
    async switchPrimaryWorkspace(sessionId, previous, cwd, workspacePaths) {
      const stored = await registry.entry(sessionId);
      const history = normalizeCwdHistory(stored?.cwdHistory, previous);
      if (history.at(-1) !== previous) history.push(previous);
      if (history.at(-1) !== cwd) history.push(cwd);
      if (isWritten(this.runtime.engine)) {
        // A reserved scratch directory is created when first needed (materializeCurrentWorkspace).
        await registry.set(sessionId, cwd, { materialized: !pendingWorkspacePaths.has(cwd), cwdHistory: history, workspacePaths, cwdNoticePending: false });
      }
      this.runtime.engine = createWorkspaceEngine(this.runtime.engine, cwd, sessionId, true, {
        workspacePaths,
        cwdTransitionPaths: undefined,
        onCwdTransitionConsumed: () => markCwdNoticeConsumed(sessionId),
      });
      await this.runtime.engine.initialize();
      this.runtime.engine.persistWorkspace?.();
      registerEngineSync(this);
      await Promise.all([this.loadSessionPlugins(sessionId), this.loadSessionTools(sessionId)]);
      await this.refreshSessionView();
      return history;
    }

    /** Validates a project directory chosen by the user; choosing a hidden project shows it again. */
    async resolveProjectDirectory(value) {
      const project = await resolveProjectInput(value, currentEngineCwd(this.runtime.engine, projectRoot));
      await projects.unhide(project);
      return project;
    }

    /**
     * Moves the current session into a project (it becomes the primary directory, other paths stay), or with `null`
     * out of its project into a fresh scratch directory, reserved like a new session's and created only when needed.
     */
    async moveSessionToProject(value) {
      const sessionId = this.runtime.engine.snapshot().session?.sessionId;
      if (sessionId && this.moveBlocked()) return this.deferSessionMove(sessionId, value);
      const operation = this.scopeMutation.then(async () => {
        const engine = this.runtime.engine;
        const id = engine.snapshot().session?.sessionId;
        if (id && this.moveBlocked()) return this.deferSessionMove(id, value);
        const previous = currentEngineCwd(engine, projectRoot);
        if (value === null && isScratchDirectory(previous)) { if (id) await clearPendingMove(id); return { ok: true, project: null, unchanged: true }; }
        let project;
        try { project = value === null ? await reserveWorkspacePath() : await this.resolveProjectDirectory(value); } catch (error) { return projectFailure(error); }
        try {
          const sessionId = engine.snapshot().session?.sessionId;
          if (!sessionId) throw new Error('session transcripts are disabled');
          const seen = new Set([projectKey(project)]);
          const paths = [project];
          for (const item of engine.getWorkspacePaths()) {
            const key = projectKey(item);
            if (key === projectKey(previous) || seen.has(key)) continue;
            seen.add(key); paths.push(path.resolve(item));
          }
          const current = engine.getWorkspacePaths();
          if (projectKey(previous) === projectKey(project) && current.length === paths.length && current.every((item, index) => projectKey(item) === projectKey(paths[index]))) {
            await clearPendingMove(sessionId);
            return { ok: true, project, unchanged: true };
          }
          if (this.moveBlocked() || engine !== this.runtime.engine) return this.deferSessionMove(sessionId, value);
          await this.switchPrimaryWorkspace(sessionId, previous, project, paths);
          await clearPendingMove(sessionId);
          return { ok: true, project: value === null ? null : project };
        } catch (error) { return workspaceFailure('SESSION_MOVE_FAILED', error); }
      });
      this.scopeMutation = operation.catch(() => undefined);
      return operation;
    }

    /** A run, a background task or a pending wake uses the current engine; the directory switch replaces it. */
    moveBlocked() { return Boolean(this.isProcessing() || this.backgroundTaskCount || this.hasPendingWake?.()); }

    /**
     * Records a move for a working session (validated now, shown in the list at once); the switch itself happens when
     * the session is next idle in a hub (applyPendingMove), so a running turn keeps its engine and directory.
     */
    async deferSessionMove(sessionId, value) {
      let project = null;
      if (value !== null) { try { project = await this.resolveProjectDirectory(value); } catch (error) { return projectFailure(error); } }
      const entry = await registry.entry(sessionId);
      if (!entry) return workspaceFailure('SESSION_MOVE_FAILED', new Error('会话尚未保存，发送消息后再移动'));
      await registry.set(sessionId, entry.cwd, { pendingMove: { project } });
      if (this.currentSessionId() === sessionId) this.pendingMoveSession = sessionId;
      return { ok: true, project, pending: true };
    }

    /** Applies a recorded move once the current session is idle; checked on state syncs, registry read once per session. */
    schedulePendingMove() {
      // Runs on every sync (also while streaming): cheap checks first, the registry is read once per session.
      const sessionId = this.currentSessionId();
      if (!sessionId || this.pendingMoveRun) return;
      if (this.pendingMoveChecked === sessionId && this.pendingMoveSession !== sessionId) return;
      if (this.moveBlocked()) return;
      this.pendingMoveRun = new Promise(resolve => setImmediate(resolve)).then(() => this.applyPendingMove(sessionId));
    }

    /** One application at a time; a failure is retried on the next sync. */
    async applyPendingMove(sessionId) {
      try {
        this.pendingMoveChecked = sessionId;
        const pending = (await registry.entry(sessionId))?.pendingMove;
        if (!pending) { if (this.pendingMoveSession === sessionId) this.pendingMoveSession = undefined; return; }
        this.pendingMoveSession = sessionId;
        if (this.moveBlocked() || this.currentSessionId() !== sessionId || this.currentSessionMode?.() === 'butler') return;
        const result = await this.moveSessionToProject(pending.project);
        if (!result.pending) {
          this.pendingMoveSession = undefined;
          // A move that can no longer happen (project folder removed) is dropped instead of retried forever.
          if (!result.ok) await clearPendingMove(sessionId);
        }
      } catch { /* retried on the next sync */ } finally { this.pendingMoveRun = undefined; }
    }

    /**
     * A new turn never starts in the old directory: after a restart the recorded move is applied before the first
     * message (a sync may not have run yet), and an application already under way is awaited.
     */
    async applyPendingMoveBeforeTurn() {
      const sessionId = this.currentSessionId();
      if (!sessionId) return;
      if (this.pendingMoveRun) await this.pendingMoveRun;
      if (this.moveBlocked() || (this.pendingMoveChecked === sessionId && this.pendingMoveSession !== sessionId)) return;
      this.pendingMoveRun = this.applyPendingMove(sessionId);
      await this.pendingMoveRun;
    }

    /** Normal sessions gain `workspace` (primary dir: latest transcript record, else the registry) and `project`. */
    async decorateSessionList(sessions, mode) {
      if (mode === 'butler') return sessions;
      const [items, saved] = await Promise.all([registry.load(), projects.load()]);
      return sessions.map((session) => {
        const mapped = items[session.sessionId];
        // A recorded move shows at once, before the working session switches its directory.
        const pending = typeof mapped === 'object' && mapped?.pendingMove ? mapped.pendingMove : undefined;
        const recorded = pending ? (pending.project || undefined) : session.workspace || (typeof mapped === 'string' ? mapped : mapped?.cwd);
        const { workspace: _workspace, ...rest } = session;
        const workspace = recorded ? path.resolve(recorded) : undefined;
        const project = workspace && !isScratchDirectory(workspace) && !saved.get(projectKey(workspace))?.hidden ? workspace : null;
        return { ...rest, ...(workspace ? { workspace } : {}), project };
      });
    }

    async listProjects() {
      const [{ sessions }, saved] = await Promise.all([this.listSessions(undefined, 'normal'), projects.load()]);
      return summarizeProjects(sessions, saved);
    }

    async projectView(dir) {
      const { projects: listed } = await this.listProjects();
      const entry = await projects.get(dir);
      return listed.find(item => projectKey(item.path) === projectKey(dir))
        ?? { path: entry?.path || dir, name: entry?.name || path.basename(dir) || dir, sessionCount: 0, updatedAt: entry?.addedAt ?? null };
    }

    async saveProject(value, name) {
      try {
        if (name !== undefined && name !== null && typeof name !== 'string') throw new Error('name must be a string');
        const dir = await resolveProjectInput(value, currentEngineCwd(this.runtime.engine, projectRoot));
        await projects.save(dir, name ?? undefined);
        return { ok: true, project: await this.projectView(dir) };
      } catch (error) { return projectFailure(error); }
    }

    async renameProject(value, name) {
      try {
        if (name !== undefined && name !== null && typeof name !== 'string') throw new Error('name must be a string');
        const raw = String(value ?? '').trim();
        if (!raw || !path.isAbsolute(raw)) throw new Error('project must be an absolute directory');
        const dir = path.resolve(raw);
        await projects.rename(dir, name ?? '');
        return { ok: true, project: await this.projectView(dir) };
      } catch (error) { return projectFailure(error); }
    }

    async removeProject(value) {
      try {
        const raw = String(value ?? '').trim();
        if (!raw || !path.isAbsolute(raw)) throw new Error('project must be an absolute directory');
        await projects.hide(path.resolve(raw));
        return { ok: true };
      } catch (error) { return projectFailure(error); }
    }

    async materializeCurrentWorkspace() {
      const candidate = currentEngineCwd(this.runtime.engine, projectRoot);
      if (!isInsideRoot(candidate, workspaceRoot)) return candidate;
      if (!pendingWorkspacePaths.has(candidate) && await pathExists(candidate)) {
        claimedWorkspacePaths.add(candidate);
        return candidate;
      }

      const cwd = await materializeWorkspacePath(candidate);
      const snapshot = this.runtime.engine.snapshot().session;
      if (!snapshot) throw new Error('session transcripts are disabled');
      if (cwd !== candidate) {
        this.runtime.engine = createWorkspaceEngine(this.runtime.engine, cwd, snapshot.sessionId, true, {
          workspacePaths: this.runtime.engine.getWorkspacePaths().map(item => item === candidate ? cwd : item),
        });
        await this.runtime.engine.initialize();
        registerEngineSync(this);
        await Promise.all([this.loadSessionPlugins(snapshot.sessionId), this.loadSessionTools(snapshot.sessionId)]);
        await this.refreshSessionView();
      }
      await registry.set(snapshot.sessionId, cwd, { materialized: true, cwdHistory: [cwd], workspacePaths: this.runtime.engine.getWorkspacePaths() });
      return cwd;
    }

    async newSession() {
      try {
        await this.detachRunningForeground('new session');
        const cwd = await reserveWorkspacePath();
        this.runtime.engine = createWorkspaceEngine(this.runtime.engine, cwd, undefined, false);
        await this.runtime.engine.initialize();
        registerEngineSync(this);
        const snapshot = this.runtime.engine.snapshot().session;
        if (!snapshot) throw new Error('session transcripts are disabled');
        await Promise.all([this.loadSessionPlugins(snapshot.sessionId), this.loadSessionTools(snapshot.sessionId)]);
        await this.refreshSessionView();
        return { ok: true, cwd };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, errorCode: 'SESSION_CREATE_FAILED', error: message };
      }
    }

    async resumeSession(sessionId) {
      if (!sessionId) return { ok: false, errorCode: 'INVALID_REQUEST', error: 'sessionId is required' };
      if (this.backgroundSessionRuns.has(sessionId)) return super.resumeSession(sessionId);
      try {
        await this.detachRunningForeground('session switch');
        const workspace = await registry.entry(sessionId);
        // An unmapped session must not inherit projectRoot (the data directory): reserve a lazy workspace.
        const cwd = workspace?.cwd || await reserveWorkspacePath();
        if (workspace && !workspace.materialized) pendingWorkspacePaths.add(cwd);
        this.runtime.engine = createWorkspaceEngine(this.runtime.engine, cwd, sessionId, true, {
          workspacePaths: workspace?.workspacePaths ?? [cwd],
          cwdTransitionPaths: undefined,
          onCwdTransitionConsumed: () => markCwdNoticeConsumed(sessionId),
        });
        await this.runtime.engine.initialize();
        registerEngineSync(this);
        const snapshot = this.runtime.engine.snapshot().session;
        if (!snapshot) throw new Error('session transcripts are disabled');
        await Promise.all([this.loadSessionPlugins(snapshot.sessionId), this.loadSessionTools(snapshot.sessionId)]);
        if (!workspace && isWritten(this.runtime.engine)) await registry.set(snapshot.sessionId, cwd, { materialized: false, cwdHistory: [cwd] });
        await this.refreshSessionView();
        return { ok: true, cwd };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, errorCode: 'SESSION_RESUME_FAILED', error: message };
      }
    }

    async deleteSession(sessionId) {
      const result = await super.deleteSession(sessionId);
      if (!result.ok || !result.replacementSessionId) return result;
      // The base fork inherits the deleted session's cwd and is never registered; give the
      // replacement its own lazily-created workspace so a later resume cannot fall back to projectRoot.
      const replacementId = result.replacementSessionId;
      const cwd = await reserveWorkspacePath();
      this.runtime.engine = createWorkspaceEngine(this.runtime.engine, cwd, replacementId, true, {
        onCwdTransitionConsumed: () => markCwdNoticeConsumed(replacementId),
      });
      await this.runtime.engine.initialize();
      registerEngineSync(this);
      await Promise.all([this.loadSessionPlugins(replacementId), this.loadSessionTools(replacementId)]);
      if (isWritten(this.runtime.engine)) await registry.set(replacementId, cwd, { materialized: false, cwdHistory: [cwd] });
      await this.refreshSessionView();
      return result;
    }

    broadcastSync() {
      this.schedulePendingMove();
      if (this.syncScheduled) return;
      this.syncScheduled = true;
      setImmediate(() => {
        this.syncScheduled = false;
        // The snapshot already contains every queued line delta; replaying them would duplicate text.
        this.discardPendingDeltaOperations();
        const payload = this.snapshot(false);
        for (const subscriber of this.subscribers) {
          const res = subscriber.response;
          if (res.destroyed || res.writableEnded) continue;
          this.send(subscriber, 'sync', payload);
        }
      });
    }
  }

  return {
    workspaceRoot,
    async createRuntime(requestedOptions = {}) {
      const { project: requestedProject, ...runtimeOptions } = requestedOptions;
      // A new session in a project works in the project directory itself: no scratch directory is reserved.
      const project = requestedProject && runtimeOptions.resume === false ? path.resolve(requestedProject) : undefined;
      const mappedWorkspace = runtimeOptions.sessionId && !project
        ? await registry.entry(runtimeOptions.sessionId)
        : undefined;
      const mappedCwd = project || mappedWorkspace?.cwd;
      // A cold start for a known session id without a mapping must reserve a workspace too; only the
      // bare scope (no session, no tab) keeps projectRoot.
      const shouldAllocate = !mappedCwd && (runtimeOptions.resume === false || Boolean(runtimeOptions.sessionId));
      const cwd = mappedCwd || (shouldAllocate ? await reserveWorkspacePath() : projectRoot);
      if (mappedWorkspace && (!mappedWorkspace.materialized || !await pathExists(mappedCwd))) {
        claimedWorkspacePaths.add(mappedCwd);
        pendingWorkspacePaths.add(mappedCwd);
      }
      const runtime = await options.createRuntime({
        ...runtimeOptions,
        cwd,
        workspacePaths: mappedWorkspace?.workspacePaths ?? [cwd],
        cwdTransitionPaths: undefined,
        onCwdTransitionConsumed: runtimeOptions.sessionId
          ? () => markCwdNoticeConsumed(runtimeOptions.sessionId)
          : undefined,
        isScratchDirectory,
        onSessionMaterialized,
      });
      const sessionId = runtime.engine.snapshot().session?.sessionId;
      if (sessionId && cwd !== projectRoot && isWritten(runtime.engine)) {
        await registry.set(sessionId, cwd, { materialized: !pendingWorkspacePaths.has(cwd) });
      }
      return runtime;
    },
    createRepl(runtime) {
      return new WorkspaceWebRepl(runtime);
    },
    projects,
    registry,
    isScratchDirectory,
  };
}

function createWorkspaceEngine(source, cwd, sessionId, resume, overrides = {}) {
  const settings = source.getModelSettings();
  return new QueryEngine({
    ...source.options,
    cwd,
    workspacePaths: [cwd],
    cwdTransitionPaths: undefined,
    model: settings.model,
    reasoning: settings.reasoning,
    ...overrides,
    session: source.options.session
      ? { ...source.options.session, sessionId, resume, mode: undefined }
      : undefined,
  });
}

function registerEngineSync(repl) {
  repl.runtime.engine.onSessionTitleChange(() => repl.broadcastSync());
}

function currentEngineCwd(engine, fallback) {
  return path.resolve(engine?.cwd || engine?.options?.cwd || fallback);
}

export async function reserveWorkspace(root, claimed = new Set()) {
  await mkdir(root, { recursive: true });
  const now = new Date();
  for (let offset = 0; offset < 120; offset += 1) {
    const candidate = path.join(root, formatWorkspaceStamp(new Date(now.getTime() + offset * 1000)));
    if (claimed.has(candidate) || await pathExists(candidate)) continue;
    claimed.add(candidate);
    return candidate;
  }
  throw new Error('unable to reserve a unique workspace directory');
}

export async function materializeWorkspace(root, candidate, claimed = new Set()) {
  await mkdir(root, { recursive: true });
  const resolvedCandidate = path.resolve(candidate);
  if (!isInsideRoot(resolvedCandidate, root)) throw new Error('workspace path is outside workspace root');
  try {
    await mkdir(resolvedCandidate);
    claimed.add(resolvedCandidate);
    return resolvedCandidate;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }

  claimed.delete(resolvedCandidate);
  const replacement = await reserveWorkspace(root, claimed);
  await mkdir(replacement);
  claimed.add(replacement);
  return replacement;
}

async function pathExists(candidate) {
  try {
    await stat(candidate);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function formatWorkspaceStamp(date) {
  const two = (value) => String(value).padStart(2, '0');
  return [
    two(date.getFullYear() % 100),
    two(date.getMonth() + 1),
    two(date.getDate()),
    two(date.getHours()),
    two(date.getMinutes()),
    two(date.getSeconds()),
  ].join('');
}

export class SessionWorkspaceRegistry {
  constructor(file, workspaceRoot) {
    this.file = file;
    this.workspaceRoot = workspaceRoot;
    this.items = undefined;
    this.writeQueue = Promise.resolve();
  }

  async get(sessionId) {
    return (await this.entry(sessionId))?.cwd;
  }

  async entry(sessionId) {
    const items = await this.load();
    const value = items[String(sessionId || '')];
    if (!value) return undefined;
    const rawCwd = typeof value === 'string' ? value : value?.cwd;
    if (!rawCwd) return undefined;
    const cwd = path.resolve(rawCwd);
    return {
      cwd,
      workspacePaths: Array.isArray(value.workspacePaths) ? [...new Set(value.workspacePaths.filter(item => typeof item === 'string' && item.trim()).map(item => path.resolve(item)))] : [cwd],
      materialized: typeof value === 'string' ? true : value.materialized !== false,
      cwdHistory: normalizeCwdHistory(typeof value === 'string' ? undefined : value.cwdHistory, cwd),
      cwdNoticePending: typeof value === 'string' ? false : value.cwdNoticePending === true,
      ...(typeof value === 'object' && value.pendingMove ? { pendingMove: { project: typeof value.pendingMove.project === 'string' ? path.resolve(value.pendingMove.project) : null } } : {}),
    };
  }

  async set(sessionId, cwd, options = {}) {
    const id = String(sessionId || '').trim();
    if (!id) return;
    const resolved = path.resolve(cwd);
    const items = await this.load();
    const previous = items[id];
    const previousObject = typeof previous === 'object' && previous ? previous : {};
    items[id] = {
      ...previousObject,
      cwd: resolved,
      workspacePaths: options.workspacePaths ?? previousObject.workspacePaths ?? [resolved],
      materialized: options.materialized === undefined ? previousObject.materialized !== false : options.materialized !== false,
      cwdHistory: normalizeCwdHistory(options.cwdHistory ?? previousObject.cwdHistory, resolved),
      cwdNoticePending: options.cwdNoticePending === undefined
        ? previousObject.cwdNoticePending === true
        : options.cwdNoticePending === true,
    };
    if (options.pendingMove !== undefined) {
      if (options.pendingMove) items[id].pendingMove = { project: options.pendingMove.project ?? null };
      else delete items[id].pendingMove;
    }
    this.writeQueue = this.writeQueue.then(async () => {
      await localMkdir(path.dirname(this.file), { recursive: true });
      // Atomic: a reader (or a crash) never sees a half-written registry.
      const temp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try {
        await writeFile(temp, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
        await rename(temp, this.file);
      } finally { await rm(temp, { force: true }).catch(() => undefined); }
    });
    await this.writeQueue;
  }

  async paths() {
    const items = await this.load();
    return Object.values(items)
      .map((value) => path.resolve(String(typeof value === 'string' ? value : value?.cwd || '')))
      .filter((value) => isInsideRoot(value, this.workspaceRoot));
  }

  async load() {
    if (this.items) return this.items;
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'));
      this.items = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      this.items = {};
    }
    return this.items;
  }
}

export async function browseWorkspace(value, currentCwd) {
  const requested = resolveWorkspaceInput(value, currentCwd);
  const locationsPromise = discoverWorkspaceLocations();
  const { current, entries } = await browseWorkspaceDirectoryOrAncestor(requested);
  const locations = await locationsPromise;
  return {
    cwd: current,
    requested,
    fallback: path.resolve(current) !== path.resolve(requested),
    parent: current === path.parse(current).root ? undefined : path.dirname(current),
    home: (workspaceHome() || os.homedir()),
    locations,
    entries: entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: path.join(current, entry.name) }))
      .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })),
  };
}

async function browseWorkspaceDirectoryOrAncestor(candidate) {
  let current = path.resolve(candidate);
  let missingError;
  while (true) {
    try {
      const info = await stat(current);
      if (!info.isDirectory()) throw new Error('路径不是文件夹');
      return { current, entries: await readdir(current, { withFileTypes: true }) };
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      missingError ||= error;
      const parent = path.dirname(current);
      if (parent === current) throw missingError;
      current = parent;
    }
  }
}

let workspaceLocationsCache;
let workspaceLocationsCachedAt = 0;

export async function discoverWorkspaceLocations() {
  if (containerMode) return [{ id: "workspace", label: "workspace", path: "/workspace", kind: "favorite" }, { id: "root", label: "/", path: "/", kind: "root" }, { id: "home", label: "root", path: "/root", kind: "home" }];
  if (workspaceLocationsCache && Date.now() - workspaceLocationsCachedAt < 5000) return workspaceLocationsCache;
  const home = (workspaceHome() || os.homedir());
  const candidates = [
    { id: 'home', label: '主目录', path: home, kind: 'home' },
    ...[
      ['desktop', '桌面', ['Desktop', '桌面']],
      ['documents', '文档', ['Documents', '文档']],
      ['downloads', '下载', ['Downloads', '下载']],
    ].flatMap(([id, label, names]) => names.map((name) => ({ id, label, path: path.join(home, name), kind: 'favorite' }))),
  ];

  if (process.platform === 'win32') {
    const drives = await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async (letter) => {
      const drivePath = `${letter}:\\`;
      return await directoryExists(drivePath)
        ? { id: `drive-${letter}`, label: `本地磁盘 (${letter}:)`, path: drivePath, kind: 'drive' }
        : undefined;
    }));
    candidates.push(...drives.filter(Boolean));
  } else {
    candidates.push({ id: 'root', label: '文件系统', path: '/', kind: 'root' });
    const mountRoots = process.platform === 'darwin'
      ? ['/Volumes']
      : ['/mnt', '/media', path.join('/media', os.userInfo().username), path.join('/run/media', os.userInfo().username)];
    for (const mountRoot of mountRoots) {
      const mounts = await readdir(mountRoot, { withFileTypes: true }).catch(() => []);
      for (const mount of mounts.filter((entry) => entry.isDirectory())) {
        candidates.push({ id: `volume-${mount.name}`, label: mount.name, path: path.join(mountRoot, mount.name), kind: 'volume' });
      }
    }
  }

  const seen = new Set();
  const locations = [];
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate.path);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key) || !await directoryExists(resolved)) continue;
    seen.add(key);
    locations.push({ ...candidate, path: resolved });
  }
  workspaceLocationsCache = locations;
  workspaceLocationsCachedAt = Date.now();
  return locations;
}

export function resolveWorkspaceInput(value, currentCwd) {
  let input = String(value || '').trim().replace(/^["']|["']$/g, '');
  if (!input) return path.resolve(currentCwd || process.cwd());
  if (input === '~') input = (workspaceHome() || os.homedir());
  else if (input.startsWith('~/') || input.startsWith('~\\')) input = path.join((workspaceHome() || os.homedir()), input.slice(2));
  input = input.replace(/[\\/]+/g, path.sep);
  if (process.platform === 'win32' && /^[a-zA-Z]:$/.test(input)) input += path.sep;
  return path.resolve(currentCwd || process.cwd(), input);
}

async function validateWorkspaceDirectory(candidate) {
  const resolved = path.resolve(candidate);
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error('路径不是文件夹');
  return resolved;
}

async function directoryExists(candidate) {
  try {
    return (await stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

function normalizeCwdHistory(value, fallback) {
  const history = Array.isArray(value) ? value.map((entry) => String(entry || '').trim()).filter(Boolean) : [];
  if (!history.length && fallback) history.push(path.resolve(fallback));
  return history;
}

function isSameOrAncestor(candidate, descendant) {
  const relative = path.relative(path.resolve(candidate), path.resolve(descendant));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function workspaceFailure(errorCode, error) {
  return { ok: false, errorCode, error: error instanceof Error ? error.message : String(error) };
}

function isInsideRoot(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}
