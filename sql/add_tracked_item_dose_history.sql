-- Apply after add_tracked_items.sql. Requires the corresponding application update.
BEGIN;

ALTER TABLE public.tracked_item_logs
  ADD COLUMN IF NOT EXISTS baseline_count INTEGER,
  ADD COLUMN IF NOT EXISTS baseline_amount NUMERIC,
  ADD COLUMN IF NOT EXISTS dose_amounts NUMERIC[] NOT NULL DEFAULT ARRAY[]::NUMERIC[],
  ADD COLUMN IF NOT EXISTS write_token UUID NOT NULL DEFAULT gen_random_uuid();

-- Older clients cannot write aggregates without maintaining the dose snapshots.
REVOKE INSERT, UPDATE, DELETE ON public.tracked_item_logs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.write_tracked_item_days(
  p_date DATE, p_operations JSONB
)
RETURNS SETOF public.tracked_item_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller UUID := auth.uid();
  item public.user_tracked_items;
  day_log public.tracked_item_logs;
  source_log public.tracked_item_logs;
  operation JSONB;
  requested_count INTEGER;
  existing_count INTEGER;
  requested_amount NUMERIC;
  current_dose NUMERIC;
  remove_count INTEGER;
BEGIN
  IF caller IS NULL OR p_date IS NULL THEN
    RAISE EXCEPTION 'Sign in and select a log date' USING ERRCODE = '42501';
  END IF;

  FOR operation IN SELECT value FROM jsonb_array_elements(p_operations) ORDER BY value->>'item_id'
  LOOP
    -- Serialize all counted, manual, and copy writes for an item, including
    -- the first write when there is no aggregate row to lock yet.
    SELECT * INTO item FROM public.user_tracked_items
    WHERE id = (operation->>'item_id')::UUID AND user_id = caller AND is_enabled
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This tracked item is unavailable' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO day_log FROM public.tracked_item_logs
    WHERE item_id = item.id AND user_id = caller AND date = p_date
    FOR UPDATE;

    IF day_log.write_token IS DISTINCT FROM (operation->>'write_token')::UUID THEN
      RAISE EXCEPTION 'The tracked log changed. Reload and try again' USING ERRCODE = 'PT409';
    END IF;

    CASE operation->>'kind'
    WHEN 'count' THEN
      IF item.kind = 'supplement' AND item.tracking_mode = 'manual' THEN
        RAISE EXCEPTION 'Tracking settings changed. Review the current setting';
      END IF;
      current_dose := COALESCE(item.dose_amount, item.goal_amount, 0);
      IF current_dose IS DISTINCT FROM (operation->>'expected_dose')::NUMERIC
          OR item.doses_per_day IS DISTINCT FROM (operation->>'expected_schedule')::INTEGER THEN
        RAISE EXCEPTION 'Tracking settings changed. Review the current dose';
      END IF;

      requested_count := (operation->>'count')::INTEGER;
      existing_count := COALESCE(NULLIF(day_log.doses_taken, 0),
        CASE WHEN day_log.amount > 0 THEN 1 ELSE 0 END);
      IF requested_count IS NULL OR requested_count < 0
          OR requested_count > GREATEST(1, item.doses_per_day, existing_count) THEN
        RAISE EXCEPTION 'Select a valid dose count';
      END IF;

      day_log.baseline_count := COALESCE(day_log.baseline_count, existing_count);
      day_log.baseline_amount := COALESCE(day_log.baseline_amount, day_log.amount, 0);
      day_log.dose_amounts := COALESCE(day_log.dose_amounts, ARRAY[]::NUMERIC[]);
      IF requested_count = 0 THEN
        day_log.baseline_count := 0;
        day_log.baseline_amount := 0;
        day_log.dose_amounts := ARRAY[]::NUMERIC[];
      ELSIF requested_count > existing_count THEN
        IF current_dose < 0 OR current_dose IN ('NaN'::NUMERIC, 'Infinity'::NUMERIC) THEN
          RAISE EXCEPTION 'Correct the dose in tracking settings before logging it';
        END IF;
        day_log.dose_amounts := day_log.dose_amounts ||
          array_fill(current_dose, ARRAY[requested_count - existing_count]);
      ELSIF requested_count < existing_count THEN
        remove_count := existing_count - requested_count;
        IF remove_count <= cardinality(day_log.dose_amounts) THEN
          day_log.dose_amounts := day_log.dose_amounts[1:cardinality(day_log.dose_amounts) - remove_count];
        ELSE
          requested_amount := (operation->>'remaining_amount')::NUMERIC;
          IF requested_amount IS NULL THEN
            RAISE EXCEPTION 'Enter the total amount remaining for % earlier doses', requested_count
              USING ERRCODE = 'PT422';
          END IF;
          IF requested_amount < 0 OR requested_amount > GREATEST(day_log.baseline_amount, 0)
              OR requested_amount = 'NaN'::NUMERIC THEN
            RAISE EXCEPTION 'Enter a valid remaining amount';
          END IF;
          day_log.baseline_count := requested_count;
          day_log.baseline_amount := requested_amount;
          day_log.dose_amounts := ARRAY[]::NUMERIC[];
        END IF;
      END IF;
      day_log.doses_taken := requested_count;
      day_log.amount := day_log.baseline_amount +
        COALESCE((SELECT SUM(dose) FROM unnest(day_log.dose_amounts) AS dose), 0);
    WHEN 'manual' THEN
      IF item.kind <> 'supplement' OR item.tracking_mode <> 'manual' THEN
        RAISE EXCEPTION 'Tracking settings changed. Review the current setting';
      END IF;
      requested_amount := (operation->>'amount')::NUMERIC;
      IF requested_amount IS NULL OR requested_amount < 0
          OR requested_amount IN ('NaN'::NUMERIC, 'Infinity'::NUMERIC) THEN
        RAISE EXCEPTION 'Enter a finite amount of zero or more';
      END IF;
      day_log.amount := requested_amount;
      day_log.doses_taken := CASE WHEN requested_amount > 0 THEN 1 ELSE 0 END;
      day_log.baseline_count := day_log.doses_taken;
      day_log.baseline_amount := requested_amount;
      day_log.dose_amounts := ARRAY[]::NUMERIC[];
    WHEN 'copy' THEN
      IF item.kind <> 'supplement' OR (operation->>'source_date')::DATE >= p_date THEN
        RAISE EXCEPTION 'Select an earlier day and an enabled supplement';
      END IF;
      SELECT * INTO source_log FROM public.tracked_item_logs
      WHERE item_id = item.id AND user_id = caller AND date = (operation->>'source_date')::DATE;
      IF NOT FOUND THEN CONTINUE; END IF;
      day_log.amount := source_log.amount;
      day_log.doses_taken := source_log.doses_taken;
      day_log.baseline_count := source_log.baseline_count;
      day_log.baseline_amount := source_log.baseline_amount;
      day_log.dose_amounts := source_log.dose_amounts;
    ELSE
      RAISE EXCEPTION 'Unknown tracked log operation';
    END CASE;

    RETURN QUERY
    INSERT INTO public.tracked_item_logs (
      user_id, item_id, date, amount, doses_taken, baseline_count, baseline_amount, dose_amounts
    ) VALUES (
      caller, item.id, p_date, day_log.amount, day_log.doses_taken,
      day_log.baseline_count, day_log.baseline_amount, day_log.dose_amounts
    )
    ON CONFLICT (item_id, date) DO UPDATE SET
      amount = EXCLUDED.amount, doses_taken = EXCLUDED.doses_taken,
      baseline_count = EXCLUDED.baseline_count, baseline_amount = EXCLUDED.baseline_amount,
      dose_amounts = EXCLUDED.dose_amounts, write_token = gen_random_uuid(), updated_at = NOW()
    WHERE tracked_item_logs.user_id = caller
    RETURNING tracked_item_logs.*;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This tracked log is unavailable' USING ERRCODE = '42501';
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.write_tracked_item_days(DATE, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.write_tracked_item_days(DATE, JSONB) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
