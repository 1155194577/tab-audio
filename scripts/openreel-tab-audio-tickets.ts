import { translateNow } from "@openreel/i18n/translate";
import { toast } from "../stores/notification-store";

export function openTabAudioTickets() {
  void import("./tab-audio-ticket-dialog.js")
    .then(({ openTicketDialog }) => openTicketDialog(translateNow))
    .catch(() => toast.error(translateNow("Could not open Tab Audio feedback. Please try again.")));
}
