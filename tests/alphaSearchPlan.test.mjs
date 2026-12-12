import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../crates/task-core/src/data_panel.rs', import.meta.url), 'utf8');
const policy = readFileSync(new URL('../crates/task-core/src/alpha_search_plan.rs', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('async fn measured_search_hint'), source.indexOf('pub fn evict_search_index_snapshot'));
const eviction = source.slice(source.indexOf('pub fn evict_search_index_snapshot'), source.indexOf('pub fn alpha_count_options'));
const page = source.slice(source.indexOf('async fn query_alpha_results_with_filter'), source.indexOf('pub struct PnlPoint'));

test('measured plan is only considered for simple keyword and Sharpe sorting', () => {
  assert.match(helper, /simple_keyword_scope\(filter\) != Some\(true\)/);
  assert.match(helper, /sort\s*\.get\("is.sharpe"\)/);
  assert.match(policy, /field != "is.sharpe"/);
  assert.match(policy, /"REGULAR"/);
  assert.match(page, /\.hint\(hint\)/);
});

test('metadata lookup is bounded and existing incomplete indexes are excluded', () => {
  assert.match(helper, /collection\s*\.list_indexes/);
  assert.match(helper, /timeout\(StdDuration::from_secs\(1\)/);
  assert.match(helper, /from_secs\(60\)/);
  for (const flag of ['sparse', 'hidden', 'partial_filter_expression', 'collation']) {
    assert.ok(policy.includes(flag));
  }
  assert.doesNotMatch(helper + policy, /\.create_index|\.drop_index|\.insert_|\.update_/);
});

test('withdrawn six-second page deadline is not accidentally reinstated', () => {
  assert.doesNotMatch(page, /PAGE_SERVER_BUDGET|PAGE_WALL_BUDGET|\.max_time\(/);
  assert.doesNotMatch(page, /from_secs\(6\)|超过9秒/);
});

test('failed find evicts index snapshot without replaying the query', () => {
  assert.match(page, /evict_search_index_snapshot\(&collection\.namespace\(\)\.to_string\(\)\)/);
  assert.match(eviction, /entries\.remove\(namespace\)/);
  assert.match(page, /No automatic retry/);
});

const adapter = readFileSync(new URL('../src-tauri/src/datas.rs', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src-tauri/src/main.rs', import.meta.url), 'utf8');

test('desktop keeps the original page, count and detail commands as thin Core delegates', () => {
  assert.match(adapter, /use quantnight_task_core::data_panel::\*/);
  for (const [name, delegate, args] of [
    ['get_alpha_results', 'query_alpha_results', 'params'],
    ['get_alpha_count', 'query_alpha_count', 'params'],
    ['search_alpha_in_all_collections', 'query_alpha_in_all_collections', 'query'],
  ]) {
    assert.ok(main.includes(`datas::${name},`));
    const body = adapter.split(`pub async fn ${name}(`)[1].split('> {')[1].split('\n}')[0];
    assert.equal(body.trim(), `${delegate}(&clients.local, &config, &${args}).await`);
  }
});
