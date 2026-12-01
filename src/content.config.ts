import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// One markdown file per experiment in src/content/experiments/.
// The homepage log lists them newest first.
const experiments = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/experiments" }),
  schema: z.object({
    number: z.number(),
    title: z.string(),
    date: z.coerce.date(),
    summary: z.string(),
    status: z.enum(["live", "in progress", "shelved", "done"]),
    tags: z.array(z.string()).default([]),
    /** Page the experiment lives on, if it has one. */
    href: z.string().optional(),
    /** Image in /public used on the log and for link previews. */
    cover: z.string().optional(),
    /** One honest line about what didn't work (yet). */
    snag: z.string().optional(),
  }),
});

export const collections = { experiments };
