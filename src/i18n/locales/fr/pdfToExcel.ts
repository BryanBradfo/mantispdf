import type { Messages } from "../../types";
import type en from "../en/pdfToExcel";

const pdfToExcel: Messages<typeof en> = {
  seoTitle: "PDF en Excel : convertir les tableaux d’un PDF en .xlsx | MantisPDF by Bradfo",
  seoDescription:
    "Convertissez les tableaux d’un PDF en feuille de calcul .xlsx modifiable, relevés bancaires sans traits compris, avec de vrais nombres et de vraies dates. Gratuit, privé, rien n’est envoyé.",
  heading: "PDF en Excel",
  intro:
    "Récupérez les tableaux d’un PDF dans une feuille de calcul .xlsx modifiable, avec des nombres et des dates que vous pouvez additionner et trier. Elle s’ouvre dans Excel, LibreOffice Calc, Numbers et Google Sheets. Le PDF est converti sur votre appareil, jamais envoyé.",
  tooLarge: "{name} dépasse {max} Mo. PDF en Excel accepte des fichiers jusqu’à {max} Mo.",
  tooManyPages: "{name} compte {count} pages. PDF en Excel accepte au plus {max} pages.",
  reading: "Lecture de la page {done} sur {total}",
  readingStart: "Lecture des pages",
  writing: "Écriture de la feuille de calcul",
  progressLabel: "Progression de la conversion",
  cancelled: "Conversion annulée.",
  convert: "Convertir",
  noText:
    "Aucun texte n’est sorti de ce PDF : ses pages sont sans doute des images numérisées. Passez-le d’abord par <link>OCR</link>, puis convertissez le PDF interrogeable.",
  noTables: "Aucun tableau trouvé dans ce PDF. Vous pouvez tout de même exporter tout son texte, une ligne par rangée dans la colonne A.",
  exportText: "Exporter tout le texte",
  options: "Options",
  layout: "Feuilles",
  layoutTable: "Une feuille par tableau",
  layoutPage: "Une feuille par page",
  layoutSingle: "Tout sur une seule feuille",
  includeText: "Inclure le texte hors des tableaux",
  includeTextHint: "Les lignes hors des tableaux vont dans la colonne A, dans l’ordre de lecture : rien n’est perdu.",
  numbers: "Reconnaître les nombres et les dates",
  numbersHint: "Les montants, les pourcentages et les dates deviennent des valeurs calculables. Désactivé, chaque cellule garde le texte du PDF.",
  opensIn: "Un fichier .xlsx : il s’ouvre dans Excel, LibreOffice Calc, Numbers et Google Sheets.",
  download: "Télécharger le .xlsx",
  downloadCsv: "Télécharger le .csv",
  downloadCsvZip: "Télécharger les .csv (ZIP, un par feuille)",
  previewLabel: "Aperçu du premier tableau",
  previewMore: "{shown} premières lignes sur {total}.",
  statPages: { one: "{count} page", other: "{count} pages" },
  statTables: { one: "{count} tableau", other: "{count} tableaux" },
  statRows: { one: "{count} ligne", other: "{count} lignes" },
  done: "Conversion terminée : {pages}, {tables}, {rows}",
  sheetTable: "Page {page}, tableau {index}",
  sheetPage: "Page {page}",
  sheetSingle: "Tableaux",
  sheetSingleText: "Contenu",
  sheetText: "Texte",
};

export default pdfToExcel;
