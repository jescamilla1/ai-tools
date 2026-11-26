#!/usr/bin/env node
// Optional UserPromptSubmit hook. When a prompt looks like several requests or a multi-part task, it adds one short
// line of context pointing Claude at the model-router skill. It adds nothing for ordinary prompts, and it cannot change
// the model or the effort level: hooks can only add context.
import fs from 'node:fs';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { }
const p = String(input.prompt || '');
if (p.length < 80 || p.startsWith('/')) process.exit(0);

const listItems = (p.match(/^\s*(?:[-*•]|\d+[.)])\s+\S/gm) || []).length;
const joiners = (p.match(/\b(?:also|and then|as well as|in addition|another (?:thing|one)|separately|meanwhile|plus)\b/gi) || []).length;
const asks = (p.match(/\b(?:can you|could you|please|i (?:also )?(?:want|need)|we (?:should|need)|let'?s|make|build|add|create|fix|review|audit|research|look into|figure out|set up)\b/gi) || []).length;
const paragraphs = p.split(/\n\s*\n/).filter(s => s.trim().length > 40).length;
const multi = listItems >= 2 || (joiners >= 1 && asks >= 3) || (paragraphs >= 3 && asks >= 3);
if (!multi) process.exit(0);

process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'This message appears to contain several requests or parts. Use the model-router skill: split independent parts across parallel subagents on the cheapest model that fits each (scout for lookups, builder for implementation, senior for review and design), and report back per request.' } }));
