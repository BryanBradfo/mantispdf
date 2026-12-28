import type { Messages } from "../../types";
import type en from "../en/wordToPdf";

const wordToPdf: Messages<typeof en> = {
  seoTitle: "Word en PDF\u00a0: convertir un .docx dans le navigateur | MantisPDF by Bradfo",
  seoDescription:
    "Convertissez un document Word (.docx) en PDF avec de vrais textes, tableaux, en-têtes, notes, liens et signets. Gratuit, privé, rien n’est envoyé, sans Office.",
  heading: "Word en PDF",
  intro:
    "Transformez un document .docx en PDF, mis en page comme dans Word, avec du texte à sélectionner, des liens qui fonctionnent et les titres en signets. Le document est converti sur votre appareil, jamais envoyé.",
  tooLarge: "{name} dépasse {max}\u00a0Mo. Word en PDF accepte des fichiers jusqu’à {max}\u00a0Mo.",
  legacy: "{name} est un ancien fichier .doc. Ouvrez-le dans Word, Pages, Google Docs ou LibreOffice, enregistrez-le en .docx et réessayez.",
  encrypted: "{name} est protégé par un mot de passe. Ouvrez-le dans Word, retirez le mot de passe et réessayez.",
  wrongType: "{name} n’est pas un document Word (.docx), ou il est endommagé.",
  tooBig: "{name} contient trop de données pour être converti ici.",
  fontsFailed: "Les polices n’ont pas pu être téléchargées. Vérifiez votre connexion et réessayez.",
  failed: "Ce document n’a pas pu être converti.",
  start: "Ouverture du document",
  layout: "Mise en page, page {page}",
  drawing: "Dessin de la page {done} sur {total}",
  writing: "Écriture du PDF",
  progressLabel: "Progression de la conversion",
  cancelled: "Conversion annulée.",
  convert: "Convertir",
  pages: { one: "{count}\u00a0page", other: "{count}\u00a0pages" },
  done: { one: "Conversion terminée\u00a0: {count}\u00a0page", other: "Conversion terminée\u00a0: {count}\u00a0pages" },
  changes: "Ce document contient des modifications suivies\u00a0: le PDF montre le texte comme si elles étaient toutes acceptées.",
  fonts: {
    one: "Cette police n’est pas disponible ici et a été remplacée par une police voisine, des lignes peuvent donc se couper ailleurs\u00a0: {names}.",
    other: "Ces polices ne sont pas disponibles ici et ont été remplacées par des polices voisines, des lignes peuvent donc se couper ailleurs\u00a0: {names}.",
  },
  missing: { one: "Aucune police ici n’a ce caractère, il a donc été omis\u00a0: {chars}", other: "Aucune police ici n’a ces caractères, ils ont donc été omis\u00a0: {chars}" },
  pictures: {
    one: "{count}\u00a0image illisible a été omise.",
    other: "{count}\u00a0images illisibles ont été omises.",
  },
  shapes: {
    one: "{count}\u00a0élément a été simplifié ou omis (graphique rare, objet abîmé ou forme inconnue).",
    other: "{count}\u00a0éléments ont été simplifiés ou omis (graphiques rares, objets abîmés ou formes inconnues).",
  },
  previewLabel: "Aperçu des pages",
  pageAlt: "Page {n}",
};

export default wordToPdf;
