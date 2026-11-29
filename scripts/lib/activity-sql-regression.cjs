// Run from the checkout root with @electric-sql/pglite installed in the
// local Node module search path. NODE_PATH can point at a temporary dev-only
// install. Each fixture creates a fresh in-memory database.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS allows Node to resolve a temporary NODE_PATH. */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");

async function testWorkoutOperations() {
  const db = new PGlite();
  const owner = '10000000-0000-0000-0000-000000000001';
  const other = '10000000-0000-0000-0000-000000000002';
  const exercise = '20000000-0000-0000-0000-000000000001';
  const active = '30000000-0000-0000-0000-000000000001';
  const day = '2026-11-29';
  await db.exec(`
  create role authenticated;
  create role anon;
  create schema auth;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('app.fixture_user', true), '')::uuid $$;
  create table exercises(id uuid primary key);
  create table exercise_logs(id uuid primary key default gen_random_uuid(), exercise_id uuid not null references exercises, user_id uuid not null, date date not null);
  create table exercise_sets(id uuid primary key default gen_random_uuid(), log_id uuid not null references exercise_logs on delete cascade, set_number int not null, is_warmup boolean not null, unique(log_id, set_number));
  insert into auth.users values ('${owner}'), ('${other}');
  insert into exercises values ('${exercise}');
  grant usage on schema auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated, anon;
  `);
  await db.exec(readFileSync("sql/add_workout_sessions.sql", "utf8"));
  await db.exec(readFileSync("sql/update_exercise_logs_cascade.sql", "utf8"));
  await db.exec(readFileSync("sql/enable_rls_legacy_tables.sql", "utf8"));
  for (let replay = 0; replay < 2; replay++) {
    await db.exec(readFileSync("sql/add_workout_set_operations.sql", "utf8"));
  }
  await db.exec(`grant select, insert, update, delete on public.workout_sessions to authenticated; insert into workout_sessions (id, user_id,date) values ('${active}','${owner}','${day}'); set role authenticated; set app.fixture_user = '${owner}';`);
  const run = async (sql, params) => (await db.query(sql, params)).rows[0]?.value;
  const create = (date) => run("select create_workout_exercise($1,$2,$3) as value", [date,exercise,active]);
  await assert.rejects(create("2026-11-28"), /selected date/);
  await db.exec("reset role; alter table exercise_sets add constraint force_rollback check (set_number > 1) not valid; set role authenticated");
  await assert.rejects(create(day), /force_rollback/);
  assert.equal(await run("select count(*)::int as value from exercise_logs"), 0);
  await db.exec("reset role; alter table exercise_sets drop constraint force_rollback; set role authenticated");
  const created = await create(day);
  assert.equal(created.exercise.id, exercise);
  assert.equal(created.sets[0].set_number, 1);
  const append = () => run("select to_jsonb(append_workout_set($1)) as value",[created.id]);
  const second = await append();
  const third = await append();
  const remove = (id) => run("select remove_workout_set($1,$2) as value", [created.id,id]);
  assert.equal(await remove(second.id), false);
  const fourth = await append();
  assert.equal(fourth.set_number, 4);
  await db.exec(`set app.fixture_user = '${other}'`);
  await assert.rejects(append(), /unavailable/);
  await assert.rejects(create(day), /selected date/);
  await db.exec(`set app.fixture_user = '${owner}'`);
  assert.equal(await remove(created.sets[0].id), false);
  assert.equal(await remove(third.id), false);
  assert.equal(await remove(fourth.id), true);
  assert.equal(await run("select count(*)::int as value from exercise_logs"), 0);
  await db.exec("reset role; set role anon");
  await assert.rejects(create(day), /permission denied/);
  await db.close();
  console.log("Workout SQL fixture passed: date/ownership, rollback, stable ordering, final delete, anonymous execute");
}

async function testTrackedDoseHistory() {
  const db = new PGlite();
  const owner = '10000000-0000-0000-0000-000000000001';
  const other = '10000000-0000-0000-0000-000000000002';
  const med = '20000000-0000-0000-0000-000000000003';
  const supplement = '20000000-0000-0000-0000-000000000002';
  const day = '2026-11-29';
  const yesterday = '2026-11-28';
  await db.exec(`
  create role authenticated;
  create role anon;
  create schema auth;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('app.fixture_user', true), '')::uuid $$;
  insert into auth.users values ('${owner}'), ('${other}');
  `);
  await db.exec(readFileSync("sql/add_tracked_items.sql", "utf8"));
  await db.exec(`
  grant usage on schema auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated, anon;
  insert into user_tracked_items(id,user_id,kind,name,unit,dose_amount,doses_per_day,tracking_mode) values
  ('${med}','${owner}','medication','fixture','mg',100,3,'goal'),
  ('${supplement}','${owner}','supplement','fixture2','mg',20,1,'manual');
  insert into tracked_item_logs(user_id,item_id,date,amount,doses_taken) values
  ('${owner}','${med}','${day}',80,2);
  `);
  for (let replay = 0; replay < 2; replay++) {
    await db.exec(readFileSync("sql/add_tracked_item_dose_history.sql", "utf8"));
    await db.exec(readFileSync("sql/add_tracked_supplement_onboarding.sql", "utf8"));
  }
  await db.exec(`set role authenticated; set app.fixture_user = '${owner}';`);
  const read = async (item, date = day) => (await db.query("select * from tracked_item_logs where item_id=$1 and date=$2", [item,date])).rows[0];
  const run = async (operation, date = day) => (await db.query("select * from write_tracked_item_days($1,$2)", [date,JSON.stringify(Array.isArray(operation) ? operation : [operation])])).rows[0];
  const count = (row, target, extra) => ({item_id: med, kind:"count", write_token:row?.write_token ?? null, count:target, expected_dose:100, expected_schedule:3, ...extra});
  const legacy = await read(med);
  assert.equal(legacy.baseline_count, null);
  const appended = await run(count(legacy, 3));
  assert.equal(appended.amount, "180");
  assert.equal(appended.baseline_amount, "80");
  assert.deepEqual(appended.dose_amounts, ["100"]);
  await assert.rejects(run(count(legacy,3)), e => e.code === "PT409");
  await assert.rejects(run(count(appended, 1)), e => e.code === "PT422");
  assert.equal((await read(med)).amount, "180");
  const removedNew = await run(count(appended, 2));
  assert.equal(removedNew.amount, "80");
  const corrected = await run(count(removedNew, 1, {remaining_amount: 35}));
  assert.equal(corrected.amount, "35");
  const reset = await run(count(corrected, 0));
  assert.equal(reset.amount, "0");
  assert.equal(reset.baseline_count, 0);
  await assert.rejects(run(count(reset, 1, {expected_dose:50})), /settings changed/);
  const created = await run({item_id:supplement, kind:"manual", amount:18.5, write_token:null}, yesterday);
  const copy = {item_id:supplement, kind:"copy", source_date:yesterday, write_token:null};
  await assert.rejects(run([copy, count(reset, 3, {expected_dose:50})]), /settings changed/);
  assert.equal(await read(supplement), undefined);
  const copied = await run(copy);
  assert.equal(copied.amount, "18.5");
  assert.equal(copied.baseline_amount, "18.5");
  assert.equal(created.amount, copied.amount);
  await db.exec(`update user_tracked_items set tracking_mode = 'goal' where id = '${supplement}'`);
  const counted = await run({item_id:supplement, kind:"count", count:1, expected_dose:20,
    expected_schedule:1, write_token:copied.write_token, remaining_amount:null});
  assert.equal(counted.amount, "18.5");
  const resetSupplement = await run({item_id:supplement, kind:"count", count:0, expected_dose:20,
    expected_schedule:1, write_token:counted.write_token});
  const appendedSupplement = await run({item_id:supplement, kind:"count", count:1, expected_dose:20,
    expected_schedule:1, write_token:resetSupplement.write_token});
  assert.deepEqual(appendedSupplement.dose_amounts, ["20"]);
  const laterCopy = await run({...copy, source_date:day}, "2026-11-30");
  assert.deepEqual(laterCopy.dose_amounts, ["20"]);
  assert.equal(laterCopy.amount, "20");

  const creatine = {
    legacy_key: "creatine", name: "Creatine", unit: "g", default_goal: 5, sort_order: 0, is_enabled: true,
  };
  const vitaminC = {
    legacy_key: "vitaminC", name: "Vitamin C", unit: "mg", default_goal: 1000, sort_order: 4, is_enabled: true,
  };
  const saveChoices = async (choices) =>
    (await db.query("select * from save_tracked_supplement_choices($1)", [JSON.stringify(choices)])).rows;
  await db.exec(`insert into user_tracked_items(user_id,kind,name,unit,dose_amount)
    values ('${owner}','supplement','Vitamin C','capsules',2)`);
  await assert.rejects(saveChoices([creatine, vitaminC]), /custom supplement/);
  assert.equal((await db.query("select count(*)::int as total from user_tracked_items where legacy_key='creatine'")).rows[0].total, 0);
  const [first] = await saveChoices([creatine]);
  assert.equal(first.tracking_mode, "manual");
  assert.equal(first.dose_amount, "5");
  assert.equal(first.doses_per_day, 1);
  await db.query("update user_tracked_items set dose_amount = 4, tracking_mode = 'goal' where id = $1", [first.id]);
  const [retry] = await saveChoices([creatine]);
  assert.equal(retry.id, first.id);
  assert.equal(retry.dose_amount, "4");
  assert.equal(retry.tracking_mode, "goal");
  assert.equal((await saveChoices([])).length, 0);
  const [disabled] = await saveChoices([{...creatine, is_enabled: false}]);
  assert.equal(disabled.is_enabled, false);
  const custom = (await db.query("select unit, dose_amount, legacy_key from user_tracked_items where name='Vitamin C'")).rows[0];
  assert.deepEqual(custom, {unit:"capsules", dose_amount:"2", legacy_key:null});
  assert.equal((await db.query("select count(*)::int as total from user_tracked_items where kind='medication'")).rows[0].total, 1);

  await assert.rejects(db.exec("update tracked_item_logs set amount = 1"), /permission denied/);
  await db.exec(`set app.fixture_user = '${other}'`);
  await assert.rejects(run(count(reset,1)), e => e.code === "42501");
  const [otherChoice] = await saveChoices([creatine]);
  assert.equal(otherChoice.user_id, other);
  assert.notEqual(otherChoice.id, first.id);
  await db.exec("reset role; set role anon");
  await assert.rejects(run(copy), /permission denied/);
  await assert.rejects(saveChoices([creatine]), /permission denied/);
  await db.close();
  console.log("Tracked SQL fixtures passed: dose snapshots, reset/replay, manual/copy, onboarding retries and permissions, atomic rollback");
}

(async () => {
  await testWorkoutOperations();
  await testTrackedDoseHistory();
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
