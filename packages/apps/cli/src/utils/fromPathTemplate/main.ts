import type { Context, LumpVariables, Maybe, MaybePromise } from '@lumpcode/core';
import camelCase from 'lodash/camelCase';
import kebabCase from 'lodash/kebabCase';
import snakeCase from 'lodash/snakeCase';
import toLower from 'lodash/toLower';
import upperFirst from 'lodash/upperFirst';

import type { ContextsKitFn } from '../../types/ContextsKitFn';
import { extractPattern, type ExtractPatternModifiers } from '../extractPattern';

/** The variables of a `fromPathTemplate` context: one matched path per template key. */
export type PathTemplateVariables<T extends Record<string, string>> = Record<Extract<keyof T, string>, string>;

const MODIFIERS: ExtractPatternModifiers = {
  upperFirst,
  kebabCase,
  snakeCase,
  lowerCase: toLower,
  camelCase,
  pascalCase: (x) => upperFirst(camelCase(x)),
};

/** Strips a leading `./` or `.\` so templates match `path.relative`-style paths from the scanner. */
const normalizeForTemplateMatch = (p: string): string => {
  if (p.startsWith('./') || p.startsWith('.\\')) {
    return p.slice(2);
  }
  return p;
};

/** `{PLACEHOLDER}` or `$modifier{PLACEHOLDER}` in a path pattern. */
const PLACEHOLDER_TOKEN = /\$\w+\{[^}]+\}|\{[^}]+\}/;

/** A capture as a context name segment: each run of characters a context name cannot hold (`/`, `.`) becomes `-`. */
const toContextNameSegment = (capture: string): string => capture.replace(/[^A-Za-z0-9_-]+/g, '-');

/** Plain `{PLACEHOLDER}` names in first-appearance order across the template's values. */
function placeholderOrder(template: Record<string, string>): string[] {
  const names = new Set<string>();
  for (const pattern of Object.values(template)) {
    for (const [, name] of pattern.matchAll(/\$\w+\{[^}]+\}|\{([^}]+)\}/g)) {
      if (name !== undefined) names.add(name);
    }
  }
  return [...names];
}

/**
 * Kit helper: a `contexts` function from a path template (`{ FILE: 'src/{NAME}.ts' }`) matched
 * against `input.files()`. Each key whose pattern matches sets that variable to the path; the
 * placeholder values, joined with `-` in the order they first appear in the template, name the
 * context, so keys listing the same captures in another order still join; a `/` or `.` in a
 * capture becomes `-`, as a context name cannot hold it. A context is kept
 * only when every key with a placeholder matched. `options(context)` sets each kept context's options.
 */
export function fromPathTemplate<
  T extends Record<string, string>,
  LV extends LumpVariables = LumpVariables,
>(
  template: T,
  { options }: {
    options?: (context: Omit<Context<PathTemplateVariables<T>>, 'options'>) => MaybePromise<Maybe<Context['options']>>;
  } = {},
): ContextsKitFn<PathTemplateVariables<T>, LV> {
  type Variables = PathTemplateVariables<T>;
  const requiredKeys = Object.keys(template).filter((key) => PLACEHOLDER_TOKEN.test(template[key]!));
  const nameOrder = placeholderOrder(template);

  return async ({ files }) => {
    const allContexts: Record<string, { name: string; variables: Record<string, string> }> = {};

    for (const codeBasePath of await files()) {
      let path = normalizeForTemplateMatch(codeBasePath.path);
      if (codeBasePath.isDir && !path.endsWith('/')) {
        path = path + '/';
      }

      for (const key in template) {
        const pathPattern = normalizeForTemplateMatch(template[key]!);
        const extracted = extractPattern(pathPattern, path, MODIFIERS);
        if (Object.keys(extracted).length === 0) {
          continue;
        }

        const contextName = nameOrder.filter((name) => Object.prototype.hasOwnProperty.call(extracted, name)).map((name) => toContextNameSegment(extracted[name]!)).join('-');

        allContexts[contextName] ??= { name: contextName, variables: {} };
        allContexts[contextName].variables[key] = path;
      }
    }

    const list = Object.values(allContexts)
      .filter((ctx) => requiredKeys.every((key) => ctx.variables[key] !== undefined))
      .sort((a, b) => a.name.localeCompare(b.name)) as Context<Variables>[];

    if (!options) {
      return list;
    }

    return Promise.all(
      list.map(async (ctx) => {
        const opts = await options({ name: ctx.name, variables: ctx.variables });
        if (opts == null) {
          return ctx;
        }
        return { ...ctx, options: { ...ctx.options, ...opts } };
      }),
    );
  };
}
