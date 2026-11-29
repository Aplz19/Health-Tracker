-- Apply after add_tracked_items.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.save_tracked_supplement_choices(p_choices JSONB)
RETURNS SETOF public.user_tracked_items
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  caller UUID := auth.uid();
  choice JSONB;
  selected BOOLEAN;
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  FOR choice IN SELECT value FROM jsonb_array_elements(p_choices) ORDER BY value->>'legacy_key'
  LOOP
    selected := (choice->>'is_enabled')::BOOLEAN;
    RETURN QUERY
    UPDATE public.user_tracked_items SET is_enabled = selected, updated_at = NOW()
    WHERE user_id = caller AND kind = 'supplement' AND legacy_key = choice->>'legacy_key'
    RETURNING user_tracked_items.*;
    IF FOUND OR selected IS NOT TRUE THEN CONTINUE; END IF;

    RETURN QUERY
    INSERT INTO public.user_tracked_items (
      user_id, kind, name, unit, dose_amount, doses_per_day, is_enabled,
      tracking_mode, goal_amount, sort_order, legacy_key
    ) VALUES (
      caller, 'supplement', choice->>'name', choice->>'unit', (choice->>'default_goal')::NUMERIC,
      1, true, 'manual', (choice->>'default_goal')::NUMERIC,
      (choice->>'sort_order')::INTEGER, choice->>'legacy_key'
    )
    ON CONFLICT (user_id, kind, name) DO UPDATE SET is_enabled = true, updated_at = NOW()
    WHERE user_tracked_items.legacy_key = EXCLUDED.legacy_key
    RETURNING user_tracked_items.*;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A custom supplement already uses this name. Review it in Settings';
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.save_tracked_supplement_choices(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_tracked_supplement_choices(JSONB) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
