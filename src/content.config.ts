import { defineCollection } from 'astro:content'
import { z } from 'astro/zod'
import { file, glob } from 'astro/loaders'

const projects = defineCollection({
  loader: glob({ base: './src/content/projects', pattern: '**/*.md' }),
  schema: z.object({
    name: z.string(),
    description: z.string().optional(),
    url: z.string().url().optional(),
    repository: z.string().url().optional(),
    year: z.number().int().optional(),
    tag: z.string().optional(),
    featured: z.boolean().default(false),
  }),
})

const hackathons = defineCollection({
  loader: file('./src/content/hackathons.yaml'),
  schema: z.object({
    name: z.string(),
    role: z.enum(['competitor', 'mentor']),
    start: z.coerce.date(),
    end: z.coerce.date().optional(),
    organizer: z.string(),
    location: z.string().optional(),
    description: z.string(),
    result: z.string().optional(),
    won: z.boolean().default(false),
    featured: z.boolean().default(false),
  }),
})

export const collections = {
  projects,
  hackathons,
}
