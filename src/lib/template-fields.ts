/** What a Word template for a resolution may contain, as {name}. */
export const TEMPLATE_FIELDS = {
  sygnatura: 'numer uchwały',
  tytul: 'tytuł (po „w sprawie”)',
  podstawa_prawna: 'podstawa prawna',
  tresc: 'treść uchwały',
  data: 'data podpisania, a przed nim data posiedzenia',
  podpis: 'kto podpisał',
  organ: 'nazwa organu',
  organizacja: 'nazwa organizacji',
  kadencja: 'kadencja',
  posiedzenie: 'nazwa posiedzenia',
  tytul_en: 'tytuł po angielsku',
  podstawa_prawna_en: 'podstawa prawna po angielsku',
  tresc_en: 'treść po angielsku',
} as const;
export type TemplateData = Record<keyof typeof TEMPLATE_FIELDS, string>;
