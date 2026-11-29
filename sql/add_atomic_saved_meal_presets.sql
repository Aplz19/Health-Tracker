-- Apply after add_saved_meal_presets.sql and the food catalog migrations.
-- Replacing the items and the preset name must be one transaction.
CREATE OR REPLACE FUNCTION public.save_my_meal_preset(
  preset_id_param uuid,
  preset_name text,
  preset_items jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  owner_id uuid := auth.uid();
  saved_id uuid;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(preset_name), '') IS NULL OR jsonb_typeof(preset_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'A preset name and item list are required' USING ERRCODE = '22023';
  END IF;

  IF preset_id_param IS NULL THEN
    INSERT INTO public.saved_meal_presets (user_id, name)
    VALUES (owner_id, preset_name)
    RETURNING id INTO saved_id;
  ELSE
    -- UPDATE serializes simultaneous replacements of the same preset.
    UPDATE public.saved_meal_presets
    SET name = preset_name, updated_at = now()
    WHERE id = preset_id_param AND user_id = owner_id
    RETURNING id INTO saved_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved meal preset is unavailable' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.saved_meal_preset_items WHERE preset_id = saved_id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(preset_items) AS item
    LEFT JOIN public.foods AS food ON food.id = (item->>'food_id')::uuid
    WHERE food.id IS NULL
       OR (item->>'servings')::numeric IS NULL
       OR (item->>'servings')::numeric <= 0
       OR (item->>'servings')::numeric >= 'Infinity'::numeric
  ) THEN
    RAISE EXCEPTION 'Each saved meal item needs an accessible food and positive servings'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.saved_meal_preset_items (preset_id, food_id, servings, sort_order)
  SELECT saved_id, (item->>'food_id')::uuid, (item->>'servings')::numeric, position - 1
  FROM jsonb_array_elements(preset_items) WITH ORDINALITY AS entry(item, position);

  RETURN saved_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_my_meal_preset(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_my_meal_preset(uuid, text, jsonb) TO authenticated;
