import type { Messages } from "../../types";
import type en from "../en/removeBlankPages";

const removeBlankPages: Messages<typeof en> = {
  seoTitle: "Supprimer les pages blanches d’un PDF | MantisPDF by Bradfo",
  seoDescription: "Repérez et supprimez les pages blanches d’un PDF, même scanné. Vous vérifiez la sélection avant d’enregistrer. Gratuit, privé, sans envoi.",
  heading: "Supprimer les pages blanches",
  intro: "Les pages vides sont repérées et sélectionnées pour vous. Vérifiez-les, puis téléchargez le reste.",
  rangeLabel: "Pages à supprimer",

  levelLabel: "Ce qui compte comme blanc",
  "level.strict": "Totalement vide",
  "level.normal": "Standard",
  "level.scan": "Scan abîmé",
  "levelHelp.strict": "Seulement les pages où il n’y a rien du tout.",
  "levelHelp.normal": "La couleur du papier, la poussière et les ombres fines du scanner sont ignorées.",
  "levelHelp.scan": "Le texte du verso visible par transparence, les taches et les perforations sont aussi ignorés. Une écriture très pâle peut passer pour du blanc\u00a0: vérifiez la sélection.",
  searching: "Recherche des pages blanches",
  searchingProgress: "Page {done} sur {total}",
  found: { one: "{count}\u00a0page blanche trouvée\u00a0: {pages}", other: "{count}\u00a0pages blanches trouvées\u00a0: {pages}" },
  none: "Aucune page blanche trouvée.",
  check: {
    one: "{count}\u00a0page est presque vide ou contient un élément invisible, et n’a pas été sélectionnée\u00a0: {pages}. Vérifiez-la avant de la supprimer.",
    other: "{count}\u00a0pages sont presque vides ou contiennent un élément invisible, et n’ont pas été sélectionnées\u00a0: {pages}. Vérifiez-les avant de les supprimer.",
  },
  selectChecked: { one: "Sélectionner aussi cette page", other: "Sélectionner aussi ces pages" },
};

export default removeBlankPages;
