import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql/SqlClient'

import { c7 } from '../../src/checker/Functions.ts'
import { c1, RoleContract } from '../../src/checker/Roles.ts'

const roles = new RoleContract({ owner: 'app_owner', visitor: 'app_visitor' })

/** Captures SQL emitted by checker queries without requiring a live Postgres instance. */
const capturingSql = (rows: ReadonlyArray<Record<string, unknown>> = []) => {
	const queries: Array<string> = []
	const render = (
		strings: TemplateStringsArray,
		values: ReadonlyArray<unknown>,
	): string =>
		strings.reduce((acc, part, i) => {
			if (i === values.length) return acc + part
			const value = values[i]
			if (typeof value === 'object' && value !== null && '__sql' in value) {
				return acc + part + String((value as { __sql: string }).__sql)
			}
			return acc + part + String(value)
		}, '')

	const tag = Object.assign(
		(strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>) => {
			const text = render(strings, values)
			const fragment = { __sql: text }
			return Object.assign(
				Effect.sync(() => {
					queries.push(text)
					return rows
				}),
				fragment,
			)
		},
		{ literal: (value: string) => ({ __sql: value }) },
	)

	const layer = Layer.succeed(SqlClient, tag as unknown as SqlClient)
	return { queries, layer }
}

describe('checker SQL contracts', () => {
	it.effect('C1 includes column-level grants from pg_attribute.attacl', () => {
		const { layer, queries } = capturingSql([
			{ object: 'column public.users.email', problem: 'holds SELECT through app_api' },
		])
		return c1(roles).pipe(
			Effect.provide(layer),
			Effect.tap((findings) =>
				Effect.sync(() => {
					expect(findings).toHaveLength(1)
					expect(findings[0]?.check).toBe('C1')
					expect(findings[0]?.object).toBe('column public.users.email')
					const sql = queries.at(-1) ?? ''
					expect(sql).toContain('pg_attribute col')
					expect(sql).toContain('aclexplode(col.attacl)')
					expect(sql).toContain('not col.attisdropped')
					expect(sql).toContain('col.attacl is not null')
				}),
			),
		)
	})

	it.effect(
		'C7 rejects bare pg_temp-only search_path and parses quoted identifiers',
		() => {
			const { layer, queries } = capturingSql([
				{
					object: 'function public.f()',
					problem: 'its search_path contains only pg_temp',
				},
			])
			return c7(roles).pipe(
				Effect.provide(layer),
				Effect.tap((findings) =>
					Effect.sync(() => {
						expect(findings).toHaveLength(1)
						expect(findings[0]?.check).toBe('C7')
						const sql = queries.at(-1) ?? ''
						expect(sql).toContain('its search_path contains only pg_temp')
						expect(sql).toContain('regexp_matches(f.path,')
						expect(sql).not.toContain('regexp_split_to_table')
						expect(sql).toContain(`and e.name <> '' and e.name <> 'pg_temp'`)
					}),
				),
			)
		},
	)

	it('C7 search_path regex handles commas and escaped quotes inside quoted identifiers', () => {
		const pattern = /\s*((?:"(?:[^"]|"")*"|[^",]+)+)\s*(?:,|$)/g
		const parse = (path: string) =>
			[...path.matchAll(pattern)].map((m) => {
				const raw = m[1]!.trim()
				return raw.startsWith('"') && raw.endsWith('"')
					? raw.slice(1, -1).replaceAll('""', '"')
					: raw.toLowerCase()
			})

		expect(parse('"a,b", pg_temp')).toEqual(['a,b', 'pg_temp'])
		expect(parse('"a""b,c", "My Schema", Public, PG_TEMP')).toEqual([
			'a"b,c',
			'My Schema',
			'public',
			'pg_temp',
		])
		expect(parse('pg_temp')).toEqual(['pg_temp'])
		expect(parse('')).toEqual([])
	})
})
