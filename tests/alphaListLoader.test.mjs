import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { createPinia, storeToRefs } from 'pinia';
import { useAnalysisStore } from '../src/stores/analysisStore.js';
import * as analysisDetails from '../src/utils/analysisAlphaDetails.js';
import {
  createAlphaListLoader, alphaCountKey, provisionalItemCount,
} from '../src/utils/alphaListLoader.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));
const params = (overrides = {}) => ({
  collection: 'alpha_results', alpha_type: 'REGULAR', region: 'USA',
  universe: 'TOP3000', page: 1, page_size: 20, embedding: 'first',
  sort_field: null, sort_order: null, ...overrides,
});
const pageResult = (page = 1, length = 20, total = 0, pageSize = 20) => ({
  data: Array.from({ length }, (_, n) => ({ id: `p${page}-${n}` })),
  total, page, page_size: pageSize,
});
function clock() {
  let time = 0, nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: time + ms }); return id; },
    clearTimer: (id) => timers.delete(id),
    advance(ms) {
      time += ms;
      for (const [id, entry] of [...timers]) {
        if (entry.at <= time) { timers.delete(id); entry.fn(); }
      }
    },
    get size() { return timers.size; },
  };
}
function harness(t, options = {}) {
  const calls = [], states = [], time = clock();
  const invoke = (command, args) => {
    const d = deferred();
    calls.push({ command, args, ...d });
    return d.promise;
  };
  const loader = createAlphaListLoader({ invoke, onState: (state) => states.push(state), ...time, ...options });
  t.after(() => loader.dispose());
  return {
    loader, calls, states, time, invoke,
    rows: () => calls.filter((c) => c.command === 'get_alpha_results'),
    counts: () => calls.filter((c) => c.command === 'get_alpha_count'),
    latest: () => states.at(-1),
  };
}

test('non-RA rows arrive before exact count; fake total is ignored and next page works', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  assert.equal(h.rows()[0].args.params.include_total, false);
  h.rows()[0].resolve(pageResult());
  await flush();
  assert.equal(h.latest().rows.length, 20);
  assert.equal(h.latest().loading, false);
  assert.equal(h.latest().total, null);
  assert.equal(h.latest().countStatus, 'pending');
  assert.equal(provisionalItemCount(1, 20, h.latest().rows), 21);
  h.counts()[0].resolve(103);
  await flush();
  assert.equal(h.latest().total, 103);
  assert.equal(h.latest().countStatus, 'exact');
  assert.equal(h.latest().rows.length, 20);
  assert.equal(provisionalItemCount(2, 20, [1, 2]), 22);
});

test('count coalesces across pagination, sorting and embedding; cached counts are reused', async (t) => {
  const h = harness(t);
  for (const p of [params(), params({ page: 2 }), params({ page: 3, sort_field: 'Sharpe', sort_order: -1 }), params({ embedding: 'second' })]) {
    h.loader.schedule(p, { immediate: true });
    await flush();
  }
  assert.equal(h.rows().length, 4);
  assert.equal(h.counts().length, 1);
  assert.equal('embedding' in h.counts()[0].args.params, false);
  assert.equal('page' in h.counts()[0].args.params, false);
  h.counts()[0].resolve(95);
  await flush();
  assert.equal(h.latest().total, 95);
  h.loader.schedule(params({ page: 4 }), { immediate: true });
  await flush();
  assert.equal(h.latest().total, 95);
  assert.equal(h.counts().length, 1);
});

test('rapid pages do not cancel filter-scoped total and stale pages cannot overwrite newest', async (t) => {
  const h = harness(t);
  for (let page = 1; page <= 3; page++) {
    h.loader.schedule(params({ page }), { immediate: true });
    await flush();
  }
  h.counts()[0].resolve(200);
  h.rows()[2].resolve(pageResult(3));
  await flush();
  h.rows()[1].reject(new Error('old page error'));
  h.rows()[0].resolve(pageResult(1));
  await flush();
  assert.equal(h.latest().page, 3);
  assert.equal(h.latest().rows[0].id, 'p3-0');
  assert.equal(h.latest().total, 200);
  assert.equal(h.latest().error, null);
});

test('count TTL starts at completion, expires at 30s, with bounded LRU cache', async (t) => {
  const h = harness(t, { maxCountEntries: 2 });
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.time.advance(5000);
  h.counts()[0].resolve(40);
  h.rows()[0].resolve(pageResult());
  await flush();
  h.time.advance(29999);
  h.loader.schedule(params({ page: 2 }), { immediate: true });
  await flush();
  assert.equal(h.counts().length, 1);
  assert.equal(h.latest().total, 40);
  h.time.advance(1);
  h.loader.schedule(params({ page: 3 }), { immediate: true });
  await flush();
  assert.equal(h.counts().length, 2);
  assert.equal(h.latest().total, null);
  h.counts()[1].resolve(41);
  await flush();
  for (const region of ['EUR', 'ASI']) {
    h.loader.schedule(params({ region }), { immediate: true });
    await flush();
    h.counts().at(-1).resolve(7);
    await flush();
  }
  h.loader.schedule(params({ page: 4 }), { immediate: true });
  await flush();
  assert.equal(h.counts().length, 5, 'USA entry was evicted, not persisted');
});

test('cached count expiring during debounce is not displayed as exact when rows start', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.counts()[0].resolve(9);
  h.rows()[0].resolve(pageResult(1, 9));
  await flush();
  h.time.advance(29900);
  h.loader.schedule(params({ embedding: 'second' }));
  h.time.advance(300);
  await flush();
  assert.equal(h.counts().length, 2);
  assert.equal(h.latest().countStatus, 'pending');
  assert.equal(h.latest().total, null);
});

test('count failure leaves usable rows, never zero, and retries on the next request', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.rows()[0].resolve(pageResult());
  h.counts()[0].reject(new Error('count unavailable'));
  await flush();
  assert.equal(h.latest().rows.length, 20);
  assert.equal(h.latest().total, null);
  assert.equal(h.latest().countStatus, 'unavailable');
  h.loader.schedule(params({ page: 2 }), { immediate: true });
  await flush();
  assert.equal(h.counts().length, 2);
  h.counts()[1].resolve(0); // Real zero is still a valid exact result.
  await flush();
  assert.equal(h.latest().total, 0);
  assert.equal(h.latest().countStatus, 'exact');
});

test('all semantic filters (including future ones) enter count key; only presentation fields are excluded', () => {
  const base = params({ query: 'abc', messages_in: ['PASS'] });
  const excluded = { page: 9, page_size: 100, sort_field: 'Fitness', sort_order: 1, embedding: 'different', include_total: false };
  assert.equal(alphaCountKey(base), alphaCountKey({ ...base, ...excluded }));
  for (const [key, value] of Object.entries({
    collection: 'other', alpha_type: 'SUPER', region: 'EUR', universe: 'TOP1000',
    query: 'xyz', exclude_query: 'volume', id: 'abc', messages_in: ['FAIL'],
    messages_nin: ['FAIL'], classifications_in: ['POWER_POOL'], delay: 0, days_within: 7,
    min_turnover: 0.1, max_turnover: 0.5, min_margin: 0.002, min_returns: 0.1,
    self_categories: ['MODEL'], future_filter: { min: 5, max: 10 },
  })) assert.notEqual(alphaCountKey(base), alphaCountKey({ ...base, [key]: value }), key);
  assert.equal(alphaCountKey({ region: 'USA', custom: { b: 2, a: 1 } }), alphaCountKey({ custom: { a: 1, b: 2 }, region: 'USA' }));
});

test('different collection/type/time/region scopes serialize exact counts', async (t) => {
  const h = harness(t);
  const scopes = [params(), params({ collection: 'other' }), params({ alpha_type: 'SUPER' }), params({ days_within: 7 }), params({ region: 'ASI' })];
  for (const [index, p] of scopes.entries()) {
    h.loader.schedule(p, { immediate: true });
    await flush();
    assert.equal(h.counts().length, index + 1);
    h.counts()[index].resolve(index + 2);
    await flush();
    assert.equal(h.latest().total, index + 2);
  }
});

test('RA and RA_PARENT retain facet totals/corrected pages; never omit or call separate count', async (t) => {
  const h = harness(t);
  for (const alpha_type of ['RA', 'RA_PARENT']) {
    h.loader.schedule(params({ alpha_type, page: 8, include_total: false }), { immediate: true });
    await flush();
    assert.equal('include_total' in h.rows().at(-1).args.params, false);
    h.rows().at(-1).resolve(pageResult(2, 1, 21));
    await flush();
    assert.equal(h.latest().total, 21);
    assert.equal(h.latest().page, 2);
    assert.equal(h.latest().countStatus, 'exact');
  }
  assert.equal(h.counts().length, 0);
});

test('new filter invalidates old rows/errors/counts immediately, before debounce fires', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ region: 'EUR' }));
  const emissions = h.states.length;
  h.rows()[0].resolve(pageResult());
  h.counts()[0].reject(new Error('old filter count error'));
  await flush();
  assert.equal(h.states.length, emissions);
  assert.equal(h.latest().rows.length, 0);
  assert.equal(h.latest().total, null);
  h.time.advance(300);
  await flush();
  h.loader.schedule(params({ region: 'ASI' }));
  const nextEmissions = h.states.length;
  h.rows()[1].reject(new Error('old filter row error'));
  h.counts()[1].resolve(400);
  await flush();
  assert.equal(h.states.length, nextEmissions);
  assert.equal(h.latest().error, null);
  assert.equal(h.latest().total, null);
});

test('snapshot is immutable from caller mutations, including nested filter arrays', async (t) => {
  const h = harness(t);
  const p = params({ messages_in: ['PASS'], future: { time: 7 } });
  h.loader.schedule(p);
  p.messages_in.push('FAIL');
  p.future.time = 8;
  p.region = 'EUR';
  h.time.advance(300);
  await flush();
  assert.deepEqual(h.rows()[0].args.params.messages_in, ['PASS']);
  assert.deepEqual(h.counts()[0].args.params.future, { time: 7 });
  assert.equal(h.rows()[0].args.params.region, 'USA');
});

test('duplicate schedules and same-key in-flight pages coalesce; immediate page cancels pending timer', async (t) => {
  const h = harness(t);
  h.loader.schedule(params());
  h.loader.schedule(params());
  assert.equal(h.time.size, 1);
  h.time.advance(299);
  await flush();
  assert.equal(h.calls.length, 0);
  h.time.advance(1);
  await flush();
  h.loader.schedule(params());
  h.loader.schedule(params(), { immediate: true });
  assert.equal(h.time.size, 0);
  await flush();
  assert.equal(h.rows().length, 1);
  h.loader.schedule(params({ region: 'EUR' }));
  h.loader.schedule(params({ region: 'EUR', page: 2 }), { immediate: true });
  assert.equal(h.time.size, 0);
  await flush();
  h.time.advance(300);
  await flush();
  assert.equal(h.rows().length, 2);
  assert.equal(h.rows()[1].args.params.page, 2);
});

test('returning to same in-flight page adopts its response under newest generation', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ page: 2 }), { immediate: true });
  await flush();
  h.loader.schedule(params(), { immediate: true });
  await flush();
  assert.equal(h.rows().length, 2);
  h.rows()[0].resolve(pageResult());
  h.counts()[0].resolve(80);
  await flush();
  assert.equal(h.latest().rows.length, 20);
  assert.equal(h.latest().page, 1);
  assert.equal(h.latest().total, 80);
});

test('dispose cancels timer and rejects in-flight rows, count and errors without emissions', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ region: 'EUR' }));
  h.loader.dispose();
  assert.equal(h.time.size, 0);
  const emissions = h.states.length;
  h.rows()[0].reject(new Error('after unmount'));
  h.counts()[0].resolve(100);
  h.time.advance(300);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  assert.equal(h.states.length, emissions);
  assert.equal(h.calls.length, 2);
});

// Compile/mount the actual script with Vue's in-memory renderer, no DOM or IPC service.
function mountPanel(t, embeddingOptions = [{ value: 'first' }]) {
  const h = harness(t);
  const source = readFileSync(new URL('../src/views/AlphaTablePanel.vue', import.meta.url), 'utf8');
  const { descriptor, errors } = parse(source);
  assert.deepEqual(errors, []);
  const template = compileTemplate({ source: descriptor.template.content, filename: 'AlphaTablePanel.vue', id: 'panel-test' });
  assert.deepEqual(template.errors, []);
  const script = compileScript(descriptor, { id: 'panel-test' }).content
    .replace(/^import .*;\n/gm, '').replace('export default', 'return');
  const config = Vue.reactive({ embeddingOptions });
  const analysis = useAnalysisStore(createPinia());
  const dependencies = {
    ref: Vue.ref, watch: Vue.watch, onMounted: Vue.onMounted,
    onBeforeUnmount: Vue.onBeforeUnmount, reactive: Vue.reactive,
    nextTick: Vue.nextTick, computed: Vue.computed,
    useMessage: () => ({ info() {}, success() {} }), invoke: h.invoke,
    DataFilters: {}, useAlphaTableColumns: () => ({ columns: [] }),
    createAlphaListLoader: (args) => createAlphaListLoader({ ...args, ...h.time }),
    provisionalItemCount, useConfigStore: () => config, useAnalysisStore: () => analysis,
  };
  const component = new Function(...Object.keys(dependencies), script)(...Object.values(dependencies));
  let state;
  const setup = component.setup;
  component.setup = (props, context) => { state = setup(props, context); return state; };
  component.render = () => null;
  const renderer = Vue.createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null,
    nextSibling: () => null, createElement: () => ({}), createText: () => ({}),
    setText() {}, setElementText() {}, patchProp() {},
  });
  const app = renderer.createApp(component);
  app.mount({});
  t.after(() => app.unmount());
  return { ...h, state, config, analysis, unmount: () => app.unmount() };
}

test('actual panel: one initial path with ready embedding, 300ms debounce, RA page reset, unmount disposal', async (t) => {
  const h = mountPanel(t);
  assert.equal(h.time.size, 1);
  h.time.advance(300);
  await flush();
  assert.equal(h.rows().length, 1);
  assert.equal(h.counts().length, 1);
  assert.equal(h.rows()[0].args.params.embedding, 'first');
  h.state.pagination.value.page = 7;
  h.state.filters.type = 'RA';
  assert.equal(h.state.pagination.value.page, 1);
  h.rows()[0].resolve(pageResult());
  h.counts()[0].resolve(200);
  await flush();
  assert.equal(h.state.data.value.length, 0);
  assert.equal(h.state.totalLabel.value, '总数统计中');
  h.unmount();
  h.time.advance(300);
  await flush();
  assert.equal(h.rows().length, 1);
});

test('actual panel: delayed embedding coalesces mount timer rather than explicit duplicate fetch', async (t) => {
  const h = mountPanel(t, []);
  h.config.embeddingOptions = [{ value: 'late' }];
  await Vue.nextTick();
  assert.equal(h.time.size, 1);
  h.time.advance(300);
  await flush();
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0].args.params.embedding, 'late');
});

test('actual panel: count updates do not overwrite enriched rows; stale correlation/PNL cannot mutate scope', async (t) => {
  const h = mountPanel(t);
  h.time.advance(300);
  await flush();
  h.rows()[0].resolve(pageResult(1, 1));
  await flush();
  const corr = h.state.calculateCorr();
  h.calls.find((c) => c.command === 'compute_correlation').resolve({ 'p1-0': { ppac_correlation: '0.2', os_correlation: '0.3' } });
  await corr;
  assert.equal(h.state.data.value[0].corr_os, '0.3');
  assert.equal(h.state.corrLoading.value, false);
  h.counts()[0].resolve(1);
  await flush();
  assert.equal(h.state.data.value[0].corr_os, '0.3');
  assert.equal(h.state.totalLabel.value, '共 1 条');
  const oldCorr = h.state.calculateCorr();
  const oldPNL = h.state.loadPNL('p1-0');
  h.state.filters.region = 'EUR';
  h.calls.filter((c) => c.command === 'compute_correlation').at(-1).resolve({ 'p1-0': { os_correlation: '0.9' } });
  h.calls.find((c) => c.command === 'get_pnl_by_id').resolve({ pnl_series: [9] });
  await Promise.all([oldCorr, oldPNL]);
  assert.deepEqual(h.state.data.value, []);
  assert.deepEqual(h.state.pnlDataMap.value, {});
  assert.equal(h.state.loadingSet.value.size, 0);
  h.state.onFiltersUpdate({ ...h.state.filters, collection: 'other', messages: ['FAIL'] });
  assert.deepEqual(h.state.filters.messages, []);
});

test('disposal before queued IPC starts prevents any external calls', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  h.loader.dispose();
  await flush();
  assert.equal(h.calls.length, 0);
});

test('actual panel: loading/error/count-unavailable labels, provisional navigation, delay zero and immediate actions', async (t) => {
  const h = mountPanel(t);
  h.state.filters.delay = 0;
  h.time.advance(300);
  await flush();
  assert.equal(h.rows()[0].args.params.delay, 0);
  assert.equal(h.counts()[0].args.params.delay, 0);
  assert.equal(h.state.rowsLoading.value, true);
  h.rows()[0].reject(new Error('row service unavailable'));
  h.counts()[0].reject(new Error('count service unavailable'));
  await flush();
  assert.equal(h.state.rowsLoading.value, false);
  assert.match(h.state.rowError.value, /row service unavailable/);
  assert.equal(h.state.totalLabel.value, '总数暂不可用');
  h.state.fetchData();
  await flush();
  assert.equal(h.state.rowError.value, '');
  h.rows()[1].resolve(pageResult());
  await flush();
  assert.equal(h.state.pagination.value.itemCount, 21);
  assert.equal(h.state.totalLabel.value, '总数统计中');
  h.state.filters.embedding = 'second';
  h.state.pagination.value.page = 2;
  h.state.fetchData();
  assert.equal(h.time.size, 0);
  await flush();
  assert.equal(h.rows().length, 3);
  assert.equal(h.rows()[2].args.params.page, 2);
  assert.equal(h.counts().length, 2);
  h.state.handlePageSizeChange(50);
  await flush();
  assert.equal(h.rows()[3].args.params.page_size, 50);
  assert.equal(h.rows()[3].args.params.page, 1);
  assert.equal(h.counts().length, 2);
});

test('actual panel: unmounted correlation/PNL successes cannot mutate rows/maps', async (t) => {
  const h = mountPanel(t);
  h.time.advance(300);
  await flush();
  h.rows()[0].resolve(pageResult(1, 1));
  await flush();
  const corr = h.state.calculateCorr();
  const pnl = h.state.loadPNL('p1-0');
  h.unmount();
  h.calls.find((c) => c.command === 'compute_correlation').resolve({ 'p1-0': { os_correlation: '0.9' } });
  h.calls.find((c) => c.command === 'get_pnl_by_id').resolve({ pnl_series: [9] });
  await Promise.all([corr, pnl]);
  assert.equal(h.state.data.value[0].corr_os, undefined);
  assert.deepEqual(h.state.pnlDataMap.value, {});
});

test('actual panel: multi-field Object.assign advances sync generations but emits only one final debounced query', async (t) => {
  const h = mountPanel(t);
  const generation = h.state.listLoader.getGeneration();
  h.state.pagination.value.page = 6;
  h.state.onFiltersUpdate({
    ...h.state.filters, collection: 'other', embedding: 'second', region: 'EUR',
    universe: 'TOP1000', type: 'SUPER', delay: 0, days: 7,
    searchQuery: '  close  ', messagesIn: ['PASS'], minTurnover: 10,
  });
  assert.ok(h.state.listLoader.getGeneration() > generation + 1);
  assert.equal(h.state.pagination.value.page, 1);
  assert.equal(h.time.size, 1);
  h.time.advance(299);
  await flush();
  assert.equal(h.calls.length, 0);
  h.time.advance(1);
  await flush();
  assert.equal(h.rows().length, 1);
  assert.equal(h.counts().length, 0);
  const rowParams = h.rows()[0].args.params;
  const expected = {
    collection: 'other', embedding: 'second', region: 'EUR', universe: 'TOP1000',
    alpha_type: 'SUPER', delay: 0, days_within: 7, query: 'close',
    messages_in: ['PASS'], min_turnover: 0.1, page: 1,
  };
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(rowParams[key], value, key);
  h.rows()[0].resolve(pageResult());
  await flush();
  assert.equal(h.counts().length, 1);
  assert.equal(alphaCountKey(rowParams), alphaCountKey(h.counts()[0].args.params));
});

for (const search of [{ query: '  close.*  ' }, { exclude_query: 'volume' }]) {
  test(`search rows succeed before count starts: ${Object.keys(search)[0]}`, async (t) => {
    const h = harness(t);
    h.loader.schedule(params(search), { immediate: true });
    await flush();
    assert.equal(h.counts().length, 0);
    for (const [key, value] of Object.entries(search)) assert.equal(h.rows()[0].args.params[key], value);
    h.rows()[0].resolve(pageResult());
    await flush();
    assert.equal(h.latest().loading, false);
    assert.equal(h.counts().length, 1);
    const pending = h.states.findIndex((s) => s.hasRows);
    assert.ok(pending >= 0);
    h.counts()[0].resolve(51);
    await flush();
    assert.equal(h.latest().total, 51);
  });
}

test('rapid searches retain only current ready filter; count concurrency is globally one', async (t) => {
  const h = harness(t);
  h.loader.schedule(params({ query: 'a' }), { immediate: true });
  await flush();
  h.rows()[0].resolve(pageResult());
  await flush();
  for (const query of ['ab', 'abc', 'abcd']) {
    h.loader.schedule(params({ query }), { immediate: true });
    await flush();
    h.rows().at(-1).resolve(pageResult());
    await flush();
    assert.equal(h.counts().length, 1, 'no second in-flight count across keys');
  }
  h.counts()[0].resolve(999);
  await flush();
  assert.equal(h.latest().total, null, 'old count must not contaminate current filter');
  assert.equal(h.counts().length, 2);
  assert.equal(h.counts()[1].args.params.query, 'abcd');
  h.counts()[1].resolve(4);
  await flush();
  assert.equal(h.latest().total, 4);
  assert.deepEqual(h.counts().map((c) => c.args.params.query), ['a', 'abcd']);
});

test('old count completion cannot start current search before its rows or during debounce', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ query: 'latest' }));
  h.counts()[0].resolve(999);
  await flush();
  assert.equal(h.counts().length, 1);
  h.time.advance(300);
  await flush();
  assert.equal(h.counts().length, 1);
  h.rows()[1].resolve(pageResult());
  await flush();
  assert.equal(h.counts().length, 2);
  assert.equal(h.counts()[1].args.params.query, 'latest');
});

test('stale search rows never trigger count, failed current rows do not either', async (t) => {
  const h = harness(t);
  h.loader.schedule(params({ query: 'old' }), { immediate: true });
  await flush();
  h.loader.schedule(params({ query: 'new' }), { immediate: true });
  await flush();
  h.rows()[0].resolve(pageResult());
  h.rows()[1].reject(new Error('search failed'));
  await flush();
  assert.equal(h.counts().length, 0);
  assert.equal(h.latest().total, null);
  assert.match(h.latest().error.message, /search failed/);
});

test('count failure releases slot for latest ready search, never zero or self-retries', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ query: 'new' }), { immediate: true });
  await flush();
  h.rows()[1].resolve(pageResult());
  await flush();
  h.counts()[0].reject(new Error('obsolete count failed'));
  await flush();
  assert.equal(h.counts().length, 2);
  assert.equal(h.latest().countError, null);
  h.counts()[1].reject(new Error('new count failed'));
  await flush();
  assert.equal(h.latest().total, null);
  assert.equal(h.latest().countStatus, 'unavailable');
  assert.equal(h.counts().length, 2);
  h.loader.schedule(params({ query: 'new', page: 2 }), { immediate: true });
  await flush();
  assert.equal(h.counts().length, 2);
  h.rows()[2].resolve(pageResult(2));
  await flush();
  assert.equal(h.counts().length, 3);
});

test('failed waiting search cannot be started by old count completion', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ query: 'failed' }), { immediate: true });
  await flush();
  h.rows()[1].reject(new Error('rows failed'));
  await flush();
  h.counts()[0].reject(new Error('count failed'));
  await flush();
  assert.equal(h.counts().length, 1);
  assert.equal(h.latest().total, null);
});

test('search pagination and sorting reuse in-flight and 30s cached counts', async (t) => {
  const h = harness(t);
  const search = params({ query: 'close', exclude_query: 'volume' });
  h.loader.schedule(search, { immediate: true });
  await flush();
  h.rows()[0].resolve(pageResult());
  await flush();
  h.loader.schedule({ ...search, page: 2, sort_field: 'Sharpe', sort_order: -1 }, { immediate: true });
  await flush();
  h.rows()[1].resolve(pageResult(2));
  await flush();
  assert.equal(h.counts().length, 1);
  h.counts()[0].resolve(61);
  await flush();
  h.time.advance(29999);
  h.loader.schedule({ ...search, page: 3 }, { immediate: true });
  await flush();
  assert.equal(h.latest().total, 61);
  assert.equal(h.counts().length, 1);
  h.time.advance(1);
  h.rows()[2].resolve(pageResult(3));
  await flush();
  assert.equal(h.counts().length, 2);
  assert.equal(h.latest().total, null);
});

for (const fail of [false, true]) {
  test(`dispose discards waiting search after old count ${fail ? 'failure' : 'success'}`, async (t) => {
    const h = harness(t);
    h.loader.schedule(params(), { immediate: true });
    await flush();
    h.loader.schedule(params({ query: 'waiting' }), { immediate: true });
    await flush();
    h.rows()[1].resolve(pageResult());
    await flush();
    h.loader.dispose();
    const emissions = h.states.length;
    if (fail) h.counts()[0].reject(new Error('late failure'));
    else h.counts()[0].resolve(5);
    h.loader.schedule(params({ query: 'after dispose' }), { immediate: true });
    await flush();
    assert.equal(h.counts().length, 1);
    assert.equal(h.rows().length, 2);
    assert.equal(h.states.length, emissions);
  });
}

test('dispose before search rows succeed never starts count', async (t) => {
  const h = harness(t);
  h.loader.schedule(params({ query: 'close' }), { immediate: true });
  await flush();
  h.loader.dispose();
  h.rows()[0].resolve(pageResult());
  await flush();
  assert.equal(h.counts().length, 0);
});

test('switching to RA drops pending separate counts while preserving facet totals', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  h.loader.schedule(params({ region: 'EUR' }), { immediate: true });
  await flush();
  h.loader.schedule(params({ alpha_type: 'RA', query: 'close' }), { immediate: true });
  await flush();
  h.rows()[2].resolve(pageResult(1, 2, 2));
  h.counts()[0].resolve(999);
  await flush();
  assert.equal(h.latest().total, 2);
  assert.equal(h.counts().length, 1);
});

test('shared search count failure is not retried by later pagination row success', async (t) => {
  const h = harness(t);
  h.loader.schedule(params({ query: 'close' }), { immediate: true });
  await flush();
  h.rows()[0].resolve(pageResult());
  await flush();
  h.loader.schedule(params({ query: 'close', page: 2 }), { immediate: true });
  await flush();
  h.counts()[0].reject(new Error('shared count failed'));
  await flush();
  h.rows()[1].resolve(pageResult(2));
  await flush();
  assert.equal(h.counts().length, 1);
  assert.equal(h.latest().countStatus, 'unavailable');
  assert.equal(h.latest().total, null);
  assert.equal(h.latest().rows[0].id, 'p2-0');
});

test('non-search counts also keep only newest filter and do not drain during debounce', async (t) => {
  const h = harness(t);
  h.loader.schedule(params(), { immediate: true });
  await flush();
  for (const region of ['EUR', 'ASI']) {
    h.loader.schedule(params({ region }), { immediate: true });
    await flush();
  }
  h.loader.schedule(params({ region: 'JPN' }));
  h.counts()[0].resolve(800);
  await flush();
  assert.equal(h.counts().length, 1);
  assert.equal(h.latest().total, null);
  h.time.advance(300);
  await flush();
  assert.equal(h.counts().length, 2);
  assert.equal(h.counts()[1].args.params.region, 'JPN');
});

test('Table context selection carries the delivered collection even after filters change', async (t) => {
  const h = mountPanel(t);
  h.state.filters.collection = 'alpha_submitted';
  h.state.filters.type = 'RA';
  h.time.advance(300);
  await flush();
  h.rows()[0].resolve({ ...pageResult(), data: [{ id: 'parent', children: [{ id: 'child' }] }] });
  await flush();
  const row = h.state.data.value[0].children[0];
  h.state.rowProps(row).onContextmenu({ preventDefault() {}, clientX: 0, clientY: 0 });
  await Vue.nextTick();
  h.state.filters.collection = 'alpha_results';
  h.state.handleMenuSelect('add-to-analysis');
  assert.deepEqual([...h.analysis.selectedAlphaIds], ['child']);
  assert.equal(h.analysis.selectedAlphasMap.get('child').collection, 'alpha_submitted');
});

// Execute the actual AnalysisPanel handlers/watchers, faking only the host APIs and rendering.
function mountAnalysis(t, { rows = [], selected = [], deferPnl = false, dataFilterOptions = [] } = {}) {
  const h = harness(t);
  const analysis = useAnalysisStore(createPinia());
  analysis.embedding = 'original_embed';
  analysis.searchResults = rows;
  analysis.selectedAlphaIds = new Set(selected.map(row => row.id));
  analysis.selectedAlphasMap = new Map(selected.map(row => [row.id, row]));
  const source = readFileSync(new URL('../src/views/AnalysisPanel.vue', import.meta.url), 'utf8');
  const filename = 'AnalysisPanel.vue';
  const { descriptor, errors } = parse(source, { filename });
  assert.deepEqual(errors, []);
  const template = compileTemplate({ source: descriptor.template.content, filename, id: 'analysis-test' });
  assert.deepEqual(template.errors, []);
  const script = compileScript(descriptor, { id: 'analysis-test' }).content
    .replace(/^import .*;\n/gm, '').replace('export default', 'return');
  const messages = [];
  const dependencies = {
    ...analysisDetails, storeToRefs,
    ref: Vue.ref, computed: Vue.computed, watch: Vue.watch, onMounted: Vue.onMounted,
    onBeforeUnmount: Vue.onBeforeUnmount, nextTick: Vue.nextTick, markRaw: Vue.markRaw, h: Vue.h,
    use() {}, LineChart: {}, ScatterChart: {}, GridComponent: {}, TooltipComponent: {},
    LegendComponent: {}, DataZoomComponent: {}, VisualMapComponent: {}, CanvasRenderer: {},
    VChart: {}, NButton: {}, useAlphaTableColumns: () => ({ columns: Vue.ref([]) }),
    useMessage: () => Object.fromEntries(['info', 'success', 'warning', 'error'].map(level => [
      level, detail => messages.push({ level, detail }),
    ])),
    useDialog: () => ({}), useQueryStore: () => ({ getQueriesByType: () => [], addQuery() {} }),
    useConfigStore: () => ({ embeddingOptions: [], dataFilterOptions }), useAnalysisStore: () => analysis,
    invoke(command, args) {
      const result = h.invoke(command, args);
      if (command === 'get_pnl_by_id' && !deferPnl) h.calls.at(-1).resolve({ pnl_series: [] });
      return result;
    },
  };
  const component = new Function(...Object.keys(dependencies), script)(...Object.values(dependencies));
  let state;
  const setup = component.setup;
  component.setup = (props, context) => { state = setup(props, context); return state; };
  component.render = () => null;
  const renderer = Vue.createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null,
    nextSibling: () => null, createElement: () => ({}), createText: () => ({}),
    setText() {}, setElementText() {}, patchProp() {},
  });
  const app = renderer.createApp(component);
  app.mount({});
  t.after(() => app.unmount());
  return {
    ...h, state, analysis, messages,
    details: () => h.calls.filter(call => call.command === 'search_alpha_in_all_collections'),
    pnls: () => h.calls.filter(call => call.command === 'get_pnl_by_id'),
    importIds(ids) {
      return state.importJsonText(JSON.stringify(ids));
    },
  };
}

const alphaRow = (id, collection, fields) => ({ id, collection, region: 'USA', settings: {}, ...fields });

test('Analysis re-add heals a selected placeholder in place and warns on a PnL-only miss', async (t) => {
  const placeholder = alphaRow('d5YKXm12', 'alpha_pnls', { region: 'Unknown' });
  const keep = alphaRow('keep', 'alpha_results');
  const h = mountAnalysis(t, { rows: [placeholder, keep], selected: [placeholder, keep] });
  h.state.newAlphaId.value = '  d5YKXm12  ';
  const adding = h.state.addAlpha();
  const request = h.details().find(call => call.args.query.embedding === 'original_embed');
  assert.deepEqual(request.args, { query: { id: 'd5YKXm12', collection: 'alpha_results', embedding: 'original_embed' } });
  const resolved = alphaRow('d5YKXm12', 'alpha_submitted', {
    settings: { region: 'USA', delay: 1 }, code: 'rank(close)', cluster_x: 7,
    cluster_y: 8, pnl_scores: { pnl: 5 }, drawdown: 0.04,
  });
  request.resolve(resolved);
  await adding;
  await Vue.nextTick();
  assert.deepEqual(h.analysis.searchResults, [resolved, keep]);
  assert.deepEqual([...h.analysis.selectedAlphaIds], ['d5YKXm12', 'keep']);
  assert.deepEqual(h.analysis.selectedAlphasMap.get('d5YKXm12'), resolved);
  assert.ok(h.pnls().some(call => call.args.query.id === 'd5YKXm12' && call.args.query.collection === 'alpha_submitted'));

  h.state.newAlphaId.value = 'pnl-only';
  const missing = h.state.addAlpha();
  h.details().at(-1).resolve(null);
  await missing;
  assert.deepEqual(h.analysis.searchResults, [resolved, keep]);
  assert.equal(h.analysis.selectedAlphaIds.has('pnl-only'), false);
  assert.equal(h.pnls().some(call => call.args.query.id === 'pnl-only'), false);
  assert.match(h.messages.at(-1).detail, /pnl-only.*未找到详情.*PnL/);
});

test('Analysis import sends one exact batch, preserves order and full metadata, and does not select rows', async (t) => {
  const old = alphaRow('old', 'alpha_results');
  const h = mountAnalysis(t, { rows: [old], selected: [old] });
  const importing = h.importIds(['B', 'miss', 'A', 'B']);
  await Vue.nextTick();
  assert.deepEqual(h.details().map(call => call.args), [
    { query: { ids: ['B', 'miss', 'A'], embedding: 'original_embed' } },
  ]);
  const rows = [alphaRow('B', 'alpha_submitted', { code: 'b', settings: { delay: 0 } }), alphaRow('A', 'alpha_results')];
  h.details()[0].resolve(rows);
  await importing;
  assert.deepEqual(h.analysis.searchResults, rows);
  assert.equal(h.analysis.selectedAlphaIds.size, 0);
  assert.equal(h.analysis.selectedAlphasMap.size, 0);
  assert.equal(h.details().length, 1);
  assert.equal(h.rows().length, 0);
  assert.match(h.messages.at(-1).detail, /2 个Alpha.*1 个ID未找到详情: miss/);
  h.state.toggleAlphaSelection('B');
  assert.deepEqual(h.analysis.selectedAlphasMap.get('B'), rows[0]);
});

test('Analysis refresh groups mixed sources, heals selected-only rows and respects concurrent selection/removal', async (t) => {
  const canonical = alphaRow('canonical', 'alpha_results');
  const missing = alphaRow('missing', 'alpha_results', { code: 'still useful' });
  const removed = alphaRow('removed', 'alpha_results');
  const rightClicked = alphaRow('right-click', 'alpha_submitted', { fitness: 0.1 });
  const placeholder = alphaRow('placeholder', 'unknown', { region: 'Unknown' });
  const h = mountAnalysis(t, {
    rows: [canonical, missing, removed, placeholder], selected: [canonical, rightClicked, placeholder],
  });
  h.analysis.selectedCollection = 'unused_dropdown_filter';
  const refreshing = h.state.refreshAlphaDetails();
  assert.equal(h.state.searchLoading.value, false);
  assert.deepEqual(h.details().map(call => call.args.query).filter(query => query.ids), [
    { ids: ['canonical', 'missing', 'removed'], collection: 'alpha_results', embedding: 'original_embed' },
    { ids: ['placeholder'], embedding: 'original_embed' },
    { ids: ['right-click'], collection: 'alpha_submitted', embedding: 'original_embed' },
  ]);
  h.state.toggleAlphaSelection('canonical');
  h.state.removeAlpha('removed');
  h.state.toggleAlphaSelection('missing');
  const newCanonical = { ...canonical, fitness: 2 };
  const newRightClicked = { ...rightClicked, fitness: 3 };
  const newPlaceholder = alphaRow('placeholder', 'alpha_submitted', { code: 'recovered' });
  const batch = id => h.details().find(call => call.args.query.ids?.includes(id));
  batch('canonical').resolve([newCanonical, removed]);
  batch('placeholder').resolve([newPlaceholder]);
  batch('right-click').resolve([newRightClicked]);
  await refreshing;
  assert.deepEqual(h.analysis.searchResults, [newCanonical, missing, newPlaceholder]);
  assert.deepEqual([...h.analysis.selectedAlphaIds], ['right-click', 'placeholder', 'missing']);
  assert.deepEqual([...h.analysis.selectedAlphasMap.values()], [newRightClicked, newPlaceholder, missing]);
  assert.match(h.messages.at(-1).detail, /1 个 Alpha 未找到详情/);
});

test('Analysis fences superseded refreshes and pre-clear imports, and resolves PnL from updated provenance', async (t) => {
  const old = alphaRow('same', 'alpha_results');
  const h = mountAnalysis(t, { rows: [old], selected: [old], deferPnl: true });
  const oldPnl = h.pnls()[0];
  const priorRefresh = h.state.refreshAlphaDetails();
  h.analysis.embedding = 'new_embed';
  await Vue.nextTick();
  const found = alphaRow('same', 'alpha_submitted', { cluster_x: 2 });
  assert.equal(h.details()[1].args.query.embedding, 'new_embed');
  h.details()[1].resolve([found]);
  await flush();
  assert.deepEqual(h.pnls().at(-1).args.query, { id: 'same', collection: 'alpha_submitted' });
  h.pnls().at(-1).resolve({ pnl_series: [2] });
  h.details()[0].resolve([{ ...old, cluster_x: -1 }]);
  oldPnl.resolve({ pnl_series: [-1] });
  await priorRefresh;
  assert.deepEqual(h.analysis.selectedAlphasMap.get('same'), found);
  assert.deepEqual(h.analysis.pnlDataMap.same, [2]);

  const importing = h.importIds(['late']);
  await Vue.nextTick();
  h.state.clearAlphaList();
  h.details().at(-1).resolve([alphaRow('late', 'alpha_results')]);
  await importing;
  assert.deepEqual(h.analysis.searchResults, []);
  assert.equal(h.analysis.selectedAlphaIds.size, 0);
  assert.equal(h.state.searchLoading.value, false);
});

test('Analysis does not restore a selection the user unchecked during re-add', async (t) => {
  const old = { id: 'id', collection: 'alpha_submitted', region: 'USA' }; // Legacy hand-built row lacks settings.
  const h = mountAnalysis(t, { rows: [old], selected: [old] });
  h.state.newAlphaId.value = 'id';
  const adding = h.state.addAlpha();
  assert.deepEqual(h.details()[0].args, { query: { id: 'id', collection: 'alpha_submitted', embedding: 'original_embed' } });
  h.state.toggleAlphaSelection('id');
  const updated = alphaRow('id', 'alpha_submitted', { code: 'rank(close)' });
  h.details()[0].resolve(updated);
  await adding;
  assert.deepEqual(h.analysis.searchResults, [updated]);
  assert.equal(h.analysis.selectedAlphaIds.size, 0);
  assert.equal(h.analysis.selectedAlphasMap.size, 0);
});

test('Analysis reuses healthy cached rows immediately and leaves explicit refresh available', async (t) => {
  const row = alphaRow('cached', 'alpha_submitted');
  const h = mountAnalysis(t, { rows: [row] });
  h.state.newAlphaId.value = 'cached';
  const selecting = h.state.addAlpha();
  assert.ok(h.analysis.selectedAlphaIds.has('cached'), 'selection is synchronous');
  assert.equal(h.details().length, 0);
  await selecting;
  h.state.newAlphaId.value = 'cached';
  await h.state.addAlpha();
  assert.equal(h.details().length, 0);
  assert.match(h.messages.at(-1).detail, /已在选择中/);

  const refreshing = h.state.refreshAlphaDetails();
  assert.deepEqual(h.details()[0].args.query, { ids: ['cached'], collection: 'alpha_submitted', embedding: 'original_embed' });
  const refreshed = { ...row, sharpe: 2 };
  h.details()[0].resolve([refreshed]);
  await refreshing;
  assert.deepEqual(h.analysis.selectedAlphasMap.get('cached'), refreshed);
});

test('Analysis gives unknown manual IDs the dropdown preference without cancelling a pending search', async (t) => {
  const h = mountAnalysis(t);
  h.analysis.selectedCollection = 'other_detail_collection';
  const searching = h.state.searchAlphas();
  h.state.newAlphaId.value = 'new';
  const adding = h.state.addAlpha();
  assert.deepEqual(h.details()[0].args.query, { id: 'new', collection: 'other_detail_collection', embedding: 'original_embed' });
  const added = alphaRow('new', 'alpha_results');
  h.details()[0].resolve(added);
  await adding;
  assert.equal(h.state.searchLoading.value, true);
  const found = alphaRow('query-row', 'other_detail_collection');
  h.rows()[0].resolve({ data: [found] });
  await searching;
  assert.deepEqual(h.analysis.searchResults, [found]);
  assert.deepEqual(h.analysis.selectedAlphasMap.get('new'), added);
});

test('Analysis manual add does not cancel a pending import or change its unselected-list semantics', async (t) => {
  const h = mountAnalysis(t);
  const importing = h.importIds(['from-file']);
  await Vue.nextTick();
  h.state.newAlphaId.value = 'manual';
  const adding = h.state.addAlpha();
  h.details()[1].resolve(alphaRow('manual', 'alpha_results'));
  await adding;
  assert.equal(h.state.searchLoading.value, true);
  const imported = alphaRow('from-file', 'alpha_submitted');
  h.details()[0].resolve([imported]);
  await importing;
  assert.deepEqual(h.analysis.searchResults, [imported]);
  assert.equal(h.analysis.selectedAlphaIds.size, 0);
  assert.equal(h.analysis.selectedAlphasMap.size, 0);
});

test('Analysis forwards configured fallback collections in manual add, import and refresh', async (t) => {
  const collections = ['alpha_results', 'custom_details'];
  const h = mountAnalysis(t, { dataFilterOptions: collections.map(value => ({ value, label: value })) });
  const row = alphaRow('custom', 'custom_details');
  h.state.newAlphaId.value = row.id;
  const adding = h.state.addAlpha();
  assert.deepEqual(h.details()[0].args.query, {
    id: row.id, collection: 'alpha_results', collections, embedding: 'original_embed',
  });
  h.details()[0].resolve(row);
  await adding;
  assert.deepEqual(h.analysis.selectedAlphasMap.get(row.id), row);

  const importing = h.importIds([row.id]);
  await Vue.nextTick();
  assert.deepEqual(h.details()[1].args.query, { ids: [row.id], collections, embedding: 'original_embed' });
  h.details()[1].resolve([row]);
  await importing;
  assert.deepEqual(h.analysis.searchResults, [row]);
  assert.equal(h.analysis.selectedAlphaIds.size, 0);

  const refreshing = h.state.refreshAlphaDetails();
  assert.deepEqual(h.details()[2].args.query, {
    ids: [row.id], collection: 'custom_details', collections, embedding: 'original_embed',
  });
  const updated = { ...row, cluster_x: 2 };
  h.details()[2].resolve([updated]);
  await refreshing;
  assert.deepEqual(h.analysis.searchResults, [updated]);
});

test('Analysis refresh recomputes selected averages from updated details when PnL stays cached', async (t) => {
  const row = alphaRow('selected', 'alpha_results', { returns: 0.1, turnover: 0.2 });
  const h = mountAnalysis(t, { rows: [row], selected: [row], deferPnl: true });
  const metrics = () => h.calls.filter(call => call.command === 'calculate_pnl_metrics');
  await Vue.nextTick();
  h.pnls()[0].resolve({ pnl_series: [{ date: '2024-01-01', pnl: 100 }] });
  h.analysis.showAveragePnL = true;
  await Vue.nextTick();
  await Vue.nextTick();
  const initial = metrics().at(-1);
  assert.equal(initial.args.avgReturns, 0.1);
  const refresh = h.state.refreshAlphaDetails();
  h.details().at(-1).resolve([{ ...row, returns: 0.3, turnover: 0.4 }]);
  await refresh;
  await Vue.nextTick();
  const updated = metrics().at(-1);
  assert.equal(updated.args.avgReturns, 0.3);
  assert.equal(updated.args.avgTurnover, 0.4);
  assert.equal(h.pnls().length, 1);
  updated.resolve({ sharpe: 3 });
  await Vue.nextTick();
  initial.resolve({ sharpe: 1 });
  await Vue.nextTick();
  assert.equal(h.state.averageMetrics.value.sharpe, 3);
});

test('Analysis importSelection uses native dialog, deduplicates open calls, handles cancel and errors', async (t) => {
  const h = mountAnalysis(t);
  const openCalls = () => h.calls.filter(call => call.command === 'open_json_file');

  const first = h.state.importSelection();
  const second = h.state.importSelection();
  assert.equal(openCalls().length, 1);
  openCalls()[0].resolve(null);
  await Promise.all([first, second]);
  assert.equal(h.details().length, 0);
  assert.equal(h.state.searchLoading.value, false);

  const failing = h.state.importSelection();
  assert.equal(openCalls().length, 2);
  openCalls()[1].reject(new Error('dialog failed'));
  await failing;
  assert.match(h.messages.at(-1).detail, /打开文件失败/);

  const importing = h.state.importSelection();
  assert.equal(openCalls().length, 3);
  openCalls()[2].resolve(JSON.stringify(['x']));
  await flush();
  assert.equal(h.details().length, 1);
  assert.deepEqual(h.details()[0].args, { query: { ids: ['x'], embedding: 'original_embed' } });
  h.details()[0].resolve([alphaRow('x', 'alpha_results')]);
  await importing;
  assert.deepEqual(h.analysis.searchResults.map(row => row.id), ['x']);
});
