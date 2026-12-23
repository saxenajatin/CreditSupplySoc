import { useForm, type FieldValues, type UseFormReturn, type DefaultValues, type Path } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { ZodTypeAny } from 'zod';
import { formErrorMap } from '@cssl/shared-validation';

/** Zod parse options for every form: untranslated Zod issues become validation:* keys. (The resolver's type wants a full ParseParams; Zod accepts a partial one.) */
const FORM_PARSE_OPTIONS = { errorMap: formErrorMap } as unknown as Parameters<typeof zodResolver>[1];
import { ApiError } from './api';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type AnyForm = UseFormReturn<any, any, any>;

/** react-hook-form bound to a shared Zod schema (the same schema the API validates with). */
export function useZodForm<S extends ZodTypeAny>(schema: S, defaultValues?: DefaultValues<FieldValues>): AnyForm {
  return useForm<any, any, any>({ resolver: zodResolver(schema as any, FORM_PARSE_OPTIONS), defaultValues, mode: 'onTouched' });
}

/** Map API VALIDATION_FAILED details onto form fields; returns true when something was mapped. */
export function applyServerErrors(form: AnyForm, err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  // A unique-value conflict names the column(s) (e.g. a username already in use): show it on that field.
  const target = err.code === 'CONFLICT' ? err.params?.target : undefined;
  if (Array.isArray(target)) {
    const fields = target.map(String).filter((f) => form.getValues(f as Path<any>) !== undefined);
    for (const f of fields) form.setError(f as Path<any>, { type: 'server', message: 'validation:inUse' });
    if (fields.length) return true;
  }
  if (!err.details?.length) return false;
  for (const d of err.details) {
    form.setError(d.field as Path<any>, { type: 'server', message: d.code });
  }
  return true;
}

/**
 * Error object for <Field error={…}> from a nested path. A validation error shows once the user has left that field
 * or tried to submit: the resolver validates the whole form on every blur, so without this an untouched sibling in a
 * field array (e.g. the rate next to a tenure just typed) would show "required" before the user reaches it.
 */
export function fieldError(form: AnyForm, path: string): { message?: string } | undefined {
  const parts = path.split('.');
  const { errors, touchedFields, submitCount } = form.formState;
  let node: any = errors;
  let touched: any = touchedFields;
  for (const p of parts) {
    node = node?.[p];
    touched = touched?.[p];
  }
  if (!node?.message) return undefined;
  const fromValidation = node.type !== 'server' && node.type !== 'manual';
  const leafUntouched = touched === undefined || touched === false;
  if (fromValidation && leafUntouched && submitCount === 0) return undefined;
  return { message: String(node.message) };
}
