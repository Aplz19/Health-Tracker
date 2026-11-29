import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const owner = "10000000-0000-0000-0000-000000000001";
const other = "10000000-0000-0000-0000-000000000002";
const existingFood = "20000000-0000-0000-0000-000000000001";
const newFood = "20000000-0000-0000-0000-000000000002";
const missingFood = "20000000-0000-0000-0000-000000000003";
const readPreset = "SELECT name, food_id, servings FROM saved_meal_presets p JOIN saved_meal_preset_items i ON i.preset_id=p.id";

test("preset replacement is transactional and requires the owning authenticated user", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE ROLE anon;
      ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT nullif(current_setting('test.user_id', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE public.foods (id uuid PRIMARY KEY);
      CREATE TABLE food_logs (
        food_id uuid REFERENCES foods(id),
        servings numeric CHECK (servings > 0)
      );
    `);
    await db.query("INSERT INTO auth.users VALUES ($1), ($2)", [owner, other]);
    await db.query("INSERT INTO public.foods VALUES ($1), ($2)", [existingFood, newFood]);
    await db.exec(await readFile("sql/add_saved_meal_presets.sql", "utf8"));
    await db.exec("GRANT SELECT, INSERT, UPDATE, DELETE ON saved_meal_presets, saved_meal_preset_items, food_logs TO authenticated; GRANT SELECT ON foods TO authenticated");
    await db.exec(await readFile("sql/add_atomic_saved_meal_presets.sql", "utf8"));
    const roles = await db.query(`
      SELECT has_function_privilege('anon', 'save_my_meal_preset(uuid,text,jsonb)', 'execute') AS anon_granted,
             has_function_privilege('authenticated', 'save_my_meal_preset(uuid,text,jsonb)', 'execute') AS authenticated_granted
    `);
    assert.deepEqual(roles.rows, [{ anon_granted: false, authenticated_granted: true }]);

    await db.exec("SET ROLE authenticated");
    const become = (id: string) => db.query("SELECT set_config('test.user_id', $1, false)", [id]);
    const save = (id: string | null, name: string, items: Array<{ food_id: string; servings: number }>) =>
      db.query<{ id: string }>("SELECT save_my_meal_preset($1, $2, $3) AS id", [id, name, JSON.stringify(items)]);

    await become(owner);
    const original = { food_id: existingFood, servings: 1 };
    const replacement = { food_id: newFood, servings: 2 };
    const { rows: [{ id }] } = await save(null, "Original", [original]);
    await assert.rejects(save(id, "Duplicate", [replacement, replacement]), { code: "23505" });
    await assert.rejects(save(id, "Missing food", [{ food_id: missingFood, servings: 2 }]), { code: "22023" });
    assert.deepEqual((await db.query(readPreset)).rows, [{ name: "Original", food_id: existingFood, servings: "1" }]);

    await become(other);
    await assert.rejects(save(id, "Other account", [replacement]), { code: "42501" });
    assert.deepEqual((await db.query(readPreset)).rows, []);

    await become(owner);
    await save(id, "Replacement", [replacement]);
    assert.deepEqual((await db.query(readPreset)).rows, [{ name: "Replacement", food_id: newFood, servings: "2" }]);

    await assert.rejects(
      db.query("INSERT INTO food_logs (food_id, servings) VALUES ($1, 1), ($2, 2)", [newFood, missingFood]),
      { code: "23503" },
    );
    assert.deepEqual((await db.query("SELECT * FROM food_logs")).rows, []);
  } finally {
    await db.close();
  }
});
