import { CatalogTemplate, renderNeutralBody, renderTemplateBody } from './template-catalog';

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

const placeholdersOf = (text: string) => (text.match(/\{\{\d+\}\}/g) ?? []).sort();

/**
 * A body the vendor typed themselves. The wording is free; the variables are not: the code sends values by position,
 * so every {{n}} of the catalogue entry must appear exactly once and nothing else may look like a variable.
 * Returns the text as it will be sent to Meta.
 */
export function checkCustomBody(t: CatalogTemplate, raw: string): string {
  const body = raw.replace(/\r\n?/g, '\n').trim();
  if (!body) throw new TemplateSubmitError('The message text is empty');
  const wanted = placeholdersOf(t.body);
  if (placeholdersOf(body).join() !== wanted.join()) {
    throw new TemplateSubmitError(wanted.length ? `The text must contain each of these variables exactly once: ${wanted.join(' ')}` : 'This template has no variables — remove the {{…}} from the text');
  }
  if (/[{}]/.test(body.replace(/\{\{\d+\}\}/g, ''))) throw new TemplateSubmitError('The characters { } are only allowed in the variables');
  checkBody(t, body);
  return body;
}

function checkBody(t: CatalogTemplate, body: string): void {
  if (body.length > MAX_BODY) throw new TemplateSubmitError(`Template "${t.name}" body is ${body.length} characters (Meta limit ${MAX_BODY}) — shorten the text`);
  if (/^\s*\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}\s*$/.test(body)) throw new TemplateSubmitError(`Template "${t.name}": Meta does not allow a variable at the very start or end of the body`);
}

/** The BODY component, with the sample values Meta reviews the variables against. */
export function bodyComponent(t: CatalogTemplate, text: string): MetaTemplateComponent {
  return t.variables.length > 0 ? { type: 'BODY', text, example: { body_text: [t.sample] } } : { type: 'BODY', text };
}

/**
 * `brand` = the business name written into the text, or `null` for wording with no name at all (the default the
 * portal uses: "Thank you for choosing us.").
 */
export function buildSubmitPayload(t: CatalogTemplate, brand: string | null, finalName: string, headerHandle?: string, customBody?: string): MetaTemplatePayload {
  if (!NAME_RE.test(finalName)) throw new TemplateSubmitError(`Invalid template name "${finalName}" (lowercase letters, digits and underscores only)`);
  if (t.variables.length !== t.sample.length) throw new TemplateSubmitError(`Template "${t.name}": variables and samples do not match`);

  let body: string;
  if (customBody !== undefined) {
    body = checkCustomBody(t, customBody);
  } else if (brand === null) {
    body = renderNeutralBody(t);
  } else {
    const cleanBrand = brand.replace(/\s+/g, ' ').trim();
    if (!cleanBrand) throw new TemplateSubmitError('Business name is empty — type the name to use, or submit without a business name');
    if (cleanBrand.length > 60) throw new TemplateSubmitError('Business name is too long for a template (60 characters at most)');
    if (/[{}*_~`]/.test(cleanBrand)) throw new TemplateSubmitError('Business name must not contain { } * _ ~ or ` (WhatsApp would read them as formatting)');
    body = renderTemplateBody(t, cleanBrand);
  }
  checkBody(t, body);

  const components: MetaTemplateComponent[] = [];
  const kind = headerMediaKind(t);
  if (kind) {
    if (!headerHandle) throw new TemplateSubmitError(`Template "${t.name}" needs a sample ${kind.toLowerCase()} for its header`);
    components.push({ type: 'HEADER', format: kind, example: { header_handle: [headerHandle] } });
  } else if (t.header.type === 'TEXT') {
    if (t.header.text.length > MAX_HEADER_TEXT || /\{\{/.test(t.header.text)) throw new TemplateSubmitError(`Template "${t.name}": invalid header text`);
    components.push({ type: 'HEADER', format: 'TEXT', text: t.header.text });
  }
  components.push(bodyComponent(t, body));

  return { name: finalName, language: SUBMIT_LANGUAGE, category: SUBMIT_CATEGORY, components };
}
