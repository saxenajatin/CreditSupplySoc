-- ─────────────────────────────────────────────────────────────────────────────
-- Number generation (member no., account no., receipt no., voucher no.)
-- Counters are advanced atomically with INSERT .. ON CONFLICT so concurrent callers never
-- receive the same number. Call inside the same transaction as the row that uses the number.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION cssl_fn_next_number(p_code text, p_branch_id uuid, p_value_date date)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  s            cssl_number_series%ROWTYPE;
  v_fy_id      uuid;
  v_fy_code    text := '';
  v_branch     text := '';
  v_scope      text;
  v_next       bigint;
  v_out        text;
  v_pad        text[];
BEGIN
  SELECT * INTO s
    FROM cssl_number_series
   WHERE code = p_code
     AND scope_key IN (COALESCE(p_branch_id::text, '*'), '*')
   ORDER BY (scope_key = '*') ASC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CSSL_NUMBER_SERIES_NOT_FOUND' USING DETAIL = p_code;
  END IF;

  IF p_branch_id IS NOT NULL THEN
    SELECT code INTO v_branch FROM cssl_branches WHERE id = p_branch_id;
  END IF;
  IF s.per_branch AND p_branch_id IS NULL THEN
    RAISE EXCEPTION 'CSSL_NUMBER_SERIES_BRANCH_REQUIRED' USING DETAIL = p_code;
  END IF;

  SELECT id, code INTO v_fy_id, v_fy_code
    FROM cssl_financial_years
   WHERE p_value_date BETWEEN start_date AND end_date;
  IF (s.reset_yearly OR position('{FY}' IN s.template) > 0) AND v_fy_id IS NULL THEN
    RAISE EXCEPTION 'CSSL_FINANCIAL_YEAR_NOT_FOUND' USING DETAIL = p_value_date::text;
  END IF;

  v_scope := (CASE WHEN s.per_branch THEN p_branch_id::text ELSE '*' END)
          || ':' || (CASE WHEN s.reset_yearly THEN v_fy_id::text ELSE '*' END);

  INSERT INTO cssl_number_counters (series_id, scope_key, last_value)
  VALUES (s.id, v_scope, s.start_value)
  ON CONFLICT (series_id, scope_key)
  DO UPDATE SET last_value = cssl_number_counters.last_value + 1
  RETURNING last_value INTO v_next;

  v_out := s.template;
  v_out := replace(v_out, '{BRANCH}', COALESCE(v_branch, ''));
  v_out := replace(v_out, '{FY}', COALESCE(v_fy_code, ''));
  v_out := replace(v_out, '{YYYY}', to_char(p_value_date, 'YYYY'));
  v_out := replace(v_out, '{YY}', to_char(p_value_date, 'YY'));
  v_out := replace(v_out, '{MM}', to_char(p_value_date, 'MM'));
  v_pad := regexp_match(v_out, '\{SEQ:(\d+)\}');
  IF v_pad IS NOT NULL THEN
    v_out := regexp_replace(
      v_out, '\{SEQ:\d+\}',
      CASE WHEN length(v_next::text) >= v_pad[1]::int THEN v_next::text
           ELSE lpad(v_next::text, v_pad[1]::int, '0') END);
  ELSE
    v_out := replace(v_out, '{SEQ}', v_next::text);
  END IF;
  RETURN v_out;
END;
$$;
