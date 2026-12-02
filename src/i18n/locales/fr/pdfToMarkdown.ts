import type { Messages } from "../../types";
import type en from "../en/pdfToMarkdown";

const pdfToMarkdown: Messages<typeof en> = {
  seoTitle: "PDF en Markdown : convertir un PDF en Markdown ou en texte | MantisPDF by Bradfo",
  seoDescription:
    "Convertissez un PDF en Markdown propre ou en texte brut, avec ses titres, ses listes et ses paragraphes, prêt à coller dans un assistant IA. Gratuit, privé, rien n’est envoyé.",
  heading: "PDF en Markdown",
  intro:
    "Transformez le texte d’un PDF en Markdown propre ou en texte brut, avec ses titres, ses listes et ses paragraphes, prêt à coller dans un assistant IA ou une application de notes. Le PDF est lu sur votre appareil, jamais envoyé.",
  tooLarge: "{name} dépasse {max} Mo. PDF en Markdown accepte des fichiers jusqu’à {max} Mo.",
  tooManyPages: "{name} compte {count} pages. PDF en Markdown accepte au plus {max} pages.",
  reading: "Lecture de la page {done} sur {total}",
  readingStart: "Lecture du texte",
  progressLabel: "Progression de la conversion",
  cancelled: "Conversion annulée.",
  convert: "Convertir",
  noText:
    "Aucun texte n’est sorti de ce PDF : ses pages sont sans doute des images numérisées. Passez-le d’abord par <link>OCR</link>, puis convertissez le PDF interrogeable.",
  formatLabel: "Format",
  markdown: "Markdown",
  plainText: "Texte brut",
  previewLabel: "Texte converti",
  truncated: "L’aperçu montre les {count} premiers caractères. La copie et le téléchargement contiennent tout le texte.",
  copy: "Copier",
  copied: "Copié",
  copyFailed: "Le texte n’a pas pu être copié ici. Téléchargez plutôt le fichier.",
  downloadMd: "Télécharger le .md",
  downloadTxt: "Télécharger le .txt",
  statPages: { one: "{count} page", other: "{count} pages" },
  statWords: { one: "{count} mot", other: "{count} mots" },
  statHeadings: { one: "{count} titre", other: "{count} titres" },
  done: "Conversion terminée : {pages}, {words}, {headings}",
};

export default pdfToMarkdown;
