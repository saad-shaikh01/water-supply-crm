import { CatalogTemplate, renderTemplateBody } from './template-catalog';

/**
 * Builds the body of Meta's `POST /{waba-id}/message_templates` for one catalogue entry.
 * Pure (no I/O) so every rule Meta enforces at review time is unit-tested here instead of discovered
 * as a rejection. Category is always UTILITY and language `en` — what the catalogue and the sender
 * (`sendTemplate` → `language: { code: 'en' }`) both assume.
 */
export const SUBMIT_LANGUAGE = 'en';
export const SUBMIT_CATEGORY = 'UTILITY';

export type MetaTemplateComponent =
  | { type: 'HEADER'; format: 'TEXT'; text: string }
  | { type: 'HEADER'; format: 'DOCUMENT' | 'IMAGE'; example: { header_handle: string[] } }
  | { type: 'BODY'; text: string; example?: { body_text: string[][] } };

export interface MetaTemplatePayload {
  name: string;
  language: string;
  category: string;
  components: MetaTemplateComponent[];
}

/** Which header kinds need a sample file uploaded to Meta before the template can be created. */
export function headerMediaKind(t: Pick<CatalogTemplate, 'header'>): 'DOCUMENT' | 'IMAGE' | null {
  return t.header.type === 'DOCUMENT' || t.header.type === 'IMAGE' ? t.header.type : null;
}

const NAME_RE = /^[a-z0-9_]{1,512}$/;
const MAX_BODY = 1024;
const MAX_HEADER_TEXT = 60;

export class TemplateSubmitError extends Error {}

export function buildSubmitPayload(t: CatalogTemplate, brand: string, finalName: string, headerHandle?: string): MetaTemplatePayload {
  if (!NAME_RE.test(finalName)) throw new TemplateSubmitError(`Invalid template name "${finalName}" (lowercase letters, digits and underscores only)`);
  const cleanBrand = brand.replace(/\s+/g, ' ').trim();
  if (!cleanBrand) throw new TemplateSubmitError('Business name is empty — set it in Company Profile first');
  if (/[{}]/.test(cleanBrand)) throw new TemplateSubmitError('Business name must not contain curly braces');
  if (t.variables.length !== t.sample.length) throw new TemplateSubmitError(`Template "${t.name}": variables and samples do not match`);

  const body = renderTemplateBody(t, cleanBrand);
  if (body.length > MAX_BODY) throw new TemplateSubmitError(`Template "${t.name}" body is ${body.length} characters (Meta limit ${MAX_BODY}) — the business name is too long`);
  if (/^\s*\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}\s*$/.test(body)) throw new TemplateSubmitError(`Template "${t.name}": Meta does not allow a variable at the very start or end of the body`);

  const components: MetaTemplateComponent[] = [];
  const kind = headerMediaKind(t);
  if (kind) {
    if (!headerHandle) throw new TemplateSubmitError(`Template "${t.name}" needs a sample ${kind.toLowerCase()} for its header`);
    components.push({ type: 'HEADER', format: kind, example: { header_handle: [headerHandle] } });
  } else if (t.header.type === 'TEXT') {
    if (t.header.text.length > MAX_HEADER_TEXT || /\{\{/.test(t.header.text)) throw new TemplateSubmitError(`Template "${t.name}": invalid header text`);
    components.push({ type: 'HEADER', format: 'TEXT', text: t.header.text });
  }
  components.push(t.variables.length > 0 ? { type: 'BODY', text: body, example: { body_text: [t.sample] } } : { type: 'BODY', text: body });

  return { name: finalName, language: SUBMIT_LANGUAGE, category: SUBMIT_CATEGORY, components };
}
