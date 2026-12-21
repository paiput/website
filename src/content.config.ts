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
    url: z.string().optional(),
  }),
})

const vinyls = defineCollection({
  loader: glob({ base: './src/content/vinyls', pattern: '**/*.md' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      artist: z.string(),
      year: z.number().int().optional(),
      color: z.string().regex(/^#[0-9a-f]{6}$/i),
      cover: image(),
      label: image().optional(),
      track: z.string(),
      // Length of each band (m:ss) on the side whose label is shown, so the
      // gaps between tracks fall where they do on the record. Tracks that run
      // into each other without a gap share one band.
      bands: z.array(z.string().regex(/^\d+:[0-5]\d$/)).optional(),
      // How much wear to lay over the cover; lower it for scans of used copies.
      wear: z.number().min(0).max(1).default(1),
      audio: z.string(),
      audioStart: z.number().nonnegative().default(0),
      acquiredAt: z.string().optional(),
      acquiredHow: z.string().optional(),
      order: z.number().int().default(0),
    }),
})

export const collections = {
  projects,
  hackathons,
  vinyls,
}
