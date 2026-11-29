-- Apply after add_workout_sessions.sql and the legacy RLS policies.
BEGIN;

CREATE OR REPLACE FUNCTION public.create_workout_exercise(
  p_date DATE, p_exercise_id UUID, p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  exercise_log public.exercise_logs;
  first_set public.exercise_sets;
  exercise public.exercises;
BEGIN
  IF p_session_id IS NOT NULL THEN
    PERFORM 1 FROM public.workout_sessions
    WHERE id = p_session_id AND user_id = auth.uid() AND date = p_date
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Workout session is unavailable for the selected date';
    END IF;
  END IF;

  SELECT * INTO STRICT exercise FROM public.exercises WHERE id = p_exercise_id;
  INSERT INTO public.exercise_logs (user_id, date, exercise_id, session_id)
  VALUES (auth.uid(), p_date, p_exercise_id, p_session_id)
  RETURNING * INTO exercise_log;

  INSERT INTO public.exercise_sets (log_id, set_number, is_warmup)
  VALUES (exercise_log.id, 1, false)
  RETURNING * INTO first_set;

  RETURN to_jsonb(exercise_log) ||
    jsonb_build_object('exercise', to_jsonb(exercise), 'sets', jsonb_build_array(to_jsonb(first_set)));
END;
$$;

CREATE OR REPLACE FUNCTION public.append_workout_set(p_log_id UUID)
RETURNS public.exercise_sets
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  new_set public.exercise_sets;
BEGIN
  PERFORM 1 FROM public.exercise_logs WHERE id = p_log_id AND user_id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exercise is unavailable. Reload the workout and try again';
  END IF;

  INSERT INTO public.exercise_sets (log_id, set_number, is_warmup)
  SELECT p_log_id, COALESCE(MAX(set_number), 0) + 1, false
  FROM public.exercise_sets WHERE log_id = p_log_id
  RETURNING * INTO new_set;

  RETURN new_set;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_workout_set(p_log_id UUID, p_set_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.exercise_logs WHERE id = p_log_id AND user_id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exercise is unavailable. Reload the workout and try again';
  END IF;

  DELETE FROM public.exercise_sets WHERE id = p_set_id AND log_id = p_log_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Set is unavailable. Reload the workout and try again';
  END IF;
  IF EXISTS (SELECT 1 FROM public.exercise_sets WHERE log_id = p_log_id) THEN
    RETURN false;
  END IF;

  DELETE FROM public.exercise_logs WHERE id = p_log_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.create_workout_exercise(DATE, UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.append_workout_set(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_workout_set(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_workout_exercise(DATE, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.append_workout_set(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_workout_set(UUID, UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
