const lifetime = 6 * 60 * 60 * 1000;
const retryDelay = 5 * 60 * 1000;
const setting = agent => `modelCatalog:${agent}`;

export function createModelCatalog(store, changed) {
  const entries = new Map();
  let stopped = false;

  function entry(agent, source) {
    const current = entries.get(agent);
    if (current?.source === source) return current;
    current?.controller?.abort();
    const saved = store.get(setting(agent), null);
    const matching = saved?.source === source && Array.isArray(saved.models);
    const next = { source, models: matching ? saved.models : null, loadedAt: matching ? saved.loadedAt : 0 };
    entries.set(agent, next);
    return next;
  }

  function refresh(agent, source, load, force = false) {
    if (stopped) return Promise.reject(new Error('TrioDock 正在退出'));
    const current = entry(agent, source);
    if (current.request) return current.request;
    if (!force && current.models && Date.now() - current.loadedAt < lifetime) return Promise.resolve(current.models);
    if (!force && current.failedAt && Date.now() - current.failedAt < retryDelay) {
      return current.models ? Promise.resolve(current.models) : Promise.reject(new Error(current.error));
    }

    const hadModels = Boolean(current.models?.length);
    const controller = new AbortController();
    current.controller = controller;
    current.error = null;
    current.request = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return load(controller.signal);
    }).then(models => {
      controller.signal.throwIfAborted();
      const loadedAt = Date.now();
      store.set(setting(agent), { source, models, loadedAt });
      Object.assign(current, { models, loadedAt, failedAt: 0 });
      return models;
    }).catch(error => {
      if (!controller.signal.aborted) {
        current.error = String(error.message || error).slice(0, 400);
        current.failedAt = Date.now();
      }
      throw error;
    }).finally(() => {
      current.request = null;
      current.controller = null;
      if (entries.get(agent) === current) changed();
    });
    // Avoid triggering a full-app snapshot reload just to flip a spinner when cached models are already shown.
    if (!hadModels || force) changed();
    return current.request;
  }

  return {
    refresh,
    snapshot(agent, source) {
      if (!source) return null;
      const { models, request, error } = entry(agent, source);
      return { models, loading: Boolean(request), error };
    },
    invalidate(agent) {
      entries.get(agent)?.controller?.abort();
      entries.delete(agent);
      store.set(setting(agent), null);
      changed();
    },
    async stop() {
      stopped = true;
      const pending = [...entries.values()].filter(item => item.request);
      entries.clear();
      for (const item of pending) item.controller.abort();
      await Promise.allSettled(pending.map(item => item.request));
    },
  };
}
