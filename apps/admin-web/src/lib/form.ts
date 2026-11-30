import { useForm, type FieldValues, type UseFormReturn, type DefaultValues, type Path } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { ZodTypeAny } from 'zod';
import { ApiError } from './api';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type AnyForm = UseFormReturn<any, any, any>;

/** react-hook-form bound to a shared Zod schema (the same schema the API validates with). */
export function useZodForm<S extends ZodTypeAny>(schema: S, defaultValues?: DefaultValues<FieldValues>): AnyForm {
  return useForm<any, any, any>({ resolver: zodResolver(schema as any), defaultValues, mode: 'onTouched' });
}

/** Map API VALIDATION_FAILED details onto form fields; returns true when something was mapped. */
export function applyServerErrors(form: AnyForm, err: unknown): boolean {
  if (!(err instanceof ApiError) || !err.details?.length) return false;
  for (const d of err.details) {
    form.setError(d.field as Path<any>, { type: 'server', message: d.code });
  }
  return true;
}

/** Error object for <Field error={…}> from a nested path. */
export function fieldError(form: AnyForm, path: string): { message?: string } | undefined {
  const parts = path.split('.');
  let node: any = form.formState.errors;
  for (const p of parts) node = node?.[p];
  return node?.message ? { message: String(node.message) } : undefined;
}
