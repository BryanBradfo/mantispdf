import type { Messages } from "../../types";
import type en from "../en/excelToPdf";

const excelToPdf: Messages<typeof en> = {
  seoTitle: "Excel en PDF\u00a0: convertir un .xlsx dans le navigateur | MantisPDF by Bradfo",
  seoDescription:
    "Convertissez un classeur Excel (.xlsx) en PDF\u00a0: tableaux larges ajustés à la page, graphiques, couleurs, zones d’impression et liens. Gratuit, privé, rien n’est envoyé.",
  heading: "Excel en PDF",
  intro:
    "Transformez un classeur .xlsx en PDF prêt à envoyer ou à imprimer\u00a0: toutes les feuilles, leurs graphiques et leurs couleurs, avec les tableaux larges ajustés à la largeur de la page. Le classeur est converti sur votre appareil, jamais envoyé.",
  tooLarge: "{name} dépasse {max}\u00a0Mo. Excel en PDF accepte des fichiers jusqu’à {max}\u00a0Mo.",
  legacy: "{name} est un ancien fichier .xls. Ouvrez-le dans Excel, Numbers, Google Sheets ou LibreOffice, enregistrez-le en .xlsx et réessayez.",
  encrypted: "{name} est protégé par un mot de passe. Ouvrez-le dans Excel, retirez le mot de passe et réessayez.",
  wrongType: "{name} n’est pas un classeur Excel (.xlsx), ou il est endommagé.",
  tooBig: "{name} donnerait plus de 5\u00a0000\u00a0pages, ou contient trop de données pour être converti ici. Définissez une zone d’impression, ou supprimez les lignes inutiles, puis réessayez.",
  empty: "{name} n’a rien à imprimer\u00a0: ses feuilles sont vides.",
  onlyHidden: "Toutes les feuilles de {name} sont masquées. Affichez celles que vous voulez dans le PDF, enregistrez le fichier et réessayez.",
  fontsFailed: "Les polices n’ont pas pu être téléchargées. Vérifiez votre connexion et réessayez.",
  failed: "Ce classeur n’a pas pu être converti.",
  start: "Ouverture du classeur",
  layout: "Mise en page, feuille {sheet}",
  drawing: "Dessin de la page {done} sur {total}",
  writing: "Écriture du PDF",
  progressLabel: "Progression de la conversion",
  cancelled: "Conversion annulée.",
  convert: "Convertir",
  pages: { one: "{count}\u00a0page", other: "{count}\u00a0pages" },
  done: { one: "Conversion terminée\u00a0: {count}\u00a0page", other: "Conversion terminée\u00a0: {count}\u00a0pages" },
  shrunk: {
    one: "{count}\u00a0feuille trop large pour la page a été réduite.",
    other: "{count}\u00a0feuilles trop larges pour la page ont été réduites.",
  },
  actualSize: "Garder la taille réelle",
  split: { one: "Les colonnes de {count}\u00a0feuille continuent sur plusieurs pages.", other: "Les colonnes de {count}\u00a0feuilles continuent sur plusieurs pages." },
  fitWidth: "Ajuster à la largeur de la page",
  hidden: { one: "{count}\u00a0feuille masquée a été laissée de côté.", other: "{count}\u00a0feuilles masquées ont été laissées de côté." },
  damaged: { one: "{count}\u00a0feuille est endommagée\u00a0: une partie peut manquer.", other: "{count}\u00a0feuilles sont endommagées\u00a0: une partie peut manquer." },
  uncalculated: {
    one: "{count}\u00a0formule n’a pas de résultat enregistré, sa cellule est donc vide. Ouvrez le classeur dans Excel, enregistrez-le et réessayez.",
    other: "{count}\u00a0formules n’ont pas de résultat enregistré, leurs cellules sont donc vides. Ouvrez le classeur dans Excel, enregistrez-le et réessayez.",
  },
  narrow: {
    one: "{count}\u00a0nombre ne tient pas dans sa colonne et s’affiche en ###, comme dans Excel. Élargissez la colonne dans le classeur pour le voir.",
    other: "{count}\u00a0nombres ne tiennent pas dans leurs colonnes et s’affichent en ###, comme dans Excel. Élargissez les colonnes dans le classeur pour les voir.",
  },
  rules: {
    one: "{count}\u00a0règle de mise en forme conditionnelle n’a pas pu être entièrement calculée ici (formule rare ou trop de cellules)\u00a0: certaines couleurs peuvent manquer.",
    other: "{count}\u00a0règles de mise en forme conditionnelle n’ont pas pu être entièrement calculées ici (formules rares ou trop de cellules)\u00a0: certaines couleurs peuvent manquer.",
  },
  fonts: {
    one: "Cette police n’est pas disponible ici et a été remplacée par une police voisine\u00a0: {names}.",
    other: "Ces polices ne sont pas disponibles ici et ont été remplacées par des polices voisines\u00a0: {names}.",
  },
  missing: {
    one: "Aucune police ici ne contient ce caractère, il a donc été retiré\u00a0: {chars}",
    other: "Aucune police ici ne contient ces caractères, ils ont donc été retirés\u00a0: {chars}",
  },
  pictures: {
    one: "{count}\u00a0image n’a pas pu être lue et a été laissée de côté.",
    other: "{count}\u00a0images n’ont pas pu être lues et ont été laissées de côté.",
  },
  shapes: {
    one: "{count}\u00a0élément a été simplifié ou laissé de côté (graphique rare, objet endommagé ou forme inconnue).",
    other: "{count}\u00a0éléments ont été simplifiés ou laissés de côté (graphiques rares, objets endommagés ou formes inconnues).",
  },
  previewLabel: "Aperçu des pages",
  pageAlt: "Page {n}",
};

export default excelToPdf;
