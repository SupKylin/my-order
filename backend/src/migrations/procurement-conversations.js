import { ProcurementConversation, ProcurementConversationRecord } from '../models.js';

export async function migrateProcurementConversations() {
  await ProcurementConversation.sync();
  await ProcurementConversationRecord.sync();
}
