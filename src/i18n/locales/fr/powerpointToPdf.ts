import type { Messages } from "../../types";
import type en from "../en/powerpointToPdf";

const powerpointToPdf: Messages<typeof en> = {
  seoTitle: "PowerPoint en PDF\u00a0: convertir un .pptx dans le navigateur | MantisPDF by Bradfo",
  seoDescription:
    "Convertissez une présentation PowerPoint (.pptx) en PDF avec de vrais textes, graphiques, tableaux, liens et signets. Gratuit, privé, rien n’est envoyé, sans Office.",
  heading: "PowerPoint en PDF",
  intro:
    "Transformez une présentation .pptx en PDF, une page par diapositive, avec du texte à sélectionner, des liens qui fonctionnent et les titres en signets. Les diapositives sont converties sur votre appareil, jamais envoyées.",
  tooLarge: "{name} dépasse {max}\u00a0Mo. PowerPoint en PDF accepte des fichiers jusqu’à {max}\u00a0Mo.",
  legacy: "{name} est un ancien fichier .ppt. Ouvrez-le dans PowerPoint, Keynote, Google Slides ou LibreOffice, enregistrez-le en .pptx et réessayez.",
  encrypted: "{name} est protégé par un mot de passe. Ouvrez-le dans PowerPoint, retirez le mot de passe et réessayez.",
  wrongType: "{name} n’est pas une présentation PowerPoint (.pptx), ou il est endommagé.",
  tooBig: "{name} contient trop de données pour être converti ici.",
  noSlides: "{name} n’a aucune diapositive à convertir.",
  onlyHidden: "Toutes les diapositives de {name} sont masquées.",
  fontsFailed: "Les polices n’ont pas pu être téléchargées. Vérifiez votre connexion et réessayez.",
  failed: "Cette présentation n’a pas pu être convertie.",
  start: "Ouverture de la présentation",
  converting: "Conversion de la diapositive {done} sur {total}",
  writing: "Écriture du PDF",
  progressLabel: "Progression de la conversion",
  cancelled: "Conversion annulée.",
  convert: "Convertir",
  convertHidden: "Convertir les diapositives masquées",
  slides: { one: "{count}\u00a0diapositive", other: "{count}\u00a0diapositives" },
  done: { one: "Conversion terminée\u00a0: {count}\u00a0diapositive", other: "Conversion terminée\u00a0: {count}\u00a0diapositives" },
  hidden: { one: "{count}\u00a0diapositive masquée a été laissée de côté.", other: "{count}\u00a0diapositives masquées ont été laissées de côté." },
  addHidden: { one: "L’ajouter", other: "Les ajouter" },
  unreadable: { one: "{count}\u00a0diapositive est abîmée\u00a0: une page blanche garde sa place.", other: "{count}\u00a0diapositives sont abîmées\u00a0: des pages blanches gardent leur place." },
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
  previewLabel: "Aperçu des diapositives",
  slideAlt: "Diapositive {n}",
};

export default powerpointToPdf;
