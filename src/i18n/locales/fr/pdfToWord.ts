import type { Messages } from "../../types";
import type en from "../en/pdfToWord";

const pdfToWord: Messages<typeof en> = {
  seoTitle: "PDF en Word : convertir un PDF en .docx modifiable | MantisPDF by Bradfo",
  seoDescription:
    "Convertissez un PDF en document Word modifiable (.docx) avec ses titres, ses listes, ses tableaux, ses images et ses liens. Gratuit, privé, rien n’est envoyé.",
  heading: "PDF en Word",
  intro:
    "Transformez un PDF en document .docx modifiable, avec ses titres, ses paragraphes, ses listes, ses tableaux, ses images et ses liens. Il s’ouvre dans Word, LibreOffice et Google Docs. Le PDF est converti sur votre appareil, jamais envoyé.",
  tooLarge: "{name} dépasse {max} Mo. PDF en Word accepte des fichiers jusqu’à {max} Mo.",
  tooManyPages: "{name} compte {count} pages. PDF en Word accepte au plus {max} pages.",
  reading: "Lecture de la page {done} sur {total}",
  readingStart: "Lecture des pages",
  writing: "Écriture du document",
  progressLabel: "Progression de la conversion",
  cancelled: "Conversion annulée.",
  convert: "Convertir",
  noText:
    "Aucun texte n’est sorti de ce PDF : ses pages sont sans doute des images numérisées. Passez-le d’abord par <link>OCR</link>, puis convertissez le PDF interrogeable.",
  options: "Options",
  pageBreaks: "Garder les sauts de page",
  pageBreaksHint: "Commencer une nouvelle page là où le PDF le fait. Désactivé, le texte s’enchaîne d’une page à l’autre.",
  images: "Inclure les images",
  imagesHint: "Photos, graphiques et schémas.",
  tables: "Détecter les tableaux",
  tablesHint: "Les tableaux tracés avec des traits deviennent des tableaux modifiables. Désactivé, leur texte devient des paragraphes.",
  opensIn: "Un fichier .docx : il s’ouvre dans Word, LibreOffice et Google Docs.",
  download: "Télécharger le .docx",
  statPages: { one: "{count} page", other: "{count} pages" },
  statParagraphs: { one: "{count} paragraphe", other: "{count} paragraphes" },
  statTables: { one: "{count} tableau", other: "{count} tableaux" },
  statImages: { one: "{count} image", other: "{count} images" },
  done: "Conversion terminée : {pages}, {paragraphs}, {tables}, {images}",
};

export default pdfToWord;
