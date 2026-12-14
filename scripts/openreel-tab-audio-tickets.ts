import { toast } from "../stores/notification-store";

export function openTabAudioTickets() {
  void import("./tab-audio-ticket-dialog.js")
    .then(({ openTicketDialog }) => openTicketDialog())
    .catch(() => toast.error("Could not open Tab Audio feedback. Please try again."));
}
