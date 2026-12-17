import { Worker } from 'bullmq';
import { connection } from '../queue.js';
import { prisma, basePrisma } from '../db.js';
import { runAsTenant } from '../context.js';
import { logger } from '../logger.js';
import { getIO } from '../socket.js';
import { runAgentFlow } from './runner.js';
import { sendWhatsAppMessage } from '../whatsapp.js';
import { enrichMultimodalContext } from './multimodal.js';

export const agentWorker = new Worker(
  'incoming-message-queue',
  async (job) => {
    const contactRow = await basePrisma.contact.findUnique({ where: { id: job.data.contactId }, select: { workspaceId: true } });
    const workspaceId = job.data.workspaceId || contactRow?.workspaceId;
    if (!workspaceId || (contactRow && contactRow.workspaceId !== workspaceId)) return;
    const ws = await basePrisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
    // Auto-reply is opt-in; re-check at run time in case it was switched off after queueing.
    if (ws?.settings?.aiAutoReply !== true) return;
    return runAsTenant(workspaceId, () => processAgentJob(job));
  },
  {
    connection,
    concurrency: 5
  }
);

async function processAgentJob(job) {
    const start = Date.now();
    const { payload, accountId, contactId, correlationId } = job.data;

    logger.info(`🤖 Agent Worker processing message: ${job.id}`, { correlationId });

    try {
      // 1. Resolve Contact & Account
      const [contact, account] = await Promise.all([
        prisma.contact.findUnique({ where: { id: contactId } }),
        prisma.account.findUnique({ where: { id: accountId } })
      ]);

      if (!contact || !account) {
        logger.error(`Contact or Account missing. Skipping job ${job.id}`);
        return;
      }
      if (contact.optInStatus === 'opted_out' || contact.isBlocklisted || contact.needsHuman) {
        logger.info('Skipping AI auto-reply (opted out, blocked or handed to a human)', { correlationId });
        return;
      }

      // 2. Handle Multimodal Enrichment (Gemini 1.5 Pro)
      let effectiveBody = payload.body || "";
      if (payload.type !== 'text' && payload.mediaUrl) {
        logger.info(`🔮 Media detected (${payload.type}). Calling Gemini for enrichment...`);
        const enrichment = await enrichMultimodalContext({
          mediaUrl: payload.mediaUrl,
          type: payload.type,
          account
        });

        if (enrichment) {
          effectiveBody = `[USER SENT ${payload.type.toUpperCase()}: ${enrichment}] ${effectiveBody}`;
        } else {
          effectiveBody = `[SYSTEM NOTE: The user sent a ${payload.type}. Please acknowledge it professionally and ask if they have any specific questions about it.] ${effectiveBody}`;
        }
      }

      if (!effectiveBody.trim() && payload.type === 'text') {
        logger.warn(`Skipping empty text message for contact ${contactId}`);
        return;
      }

      // 3. Run AI Agent Flow (The reasoning part)
      const agentStart = Date.now();
      const { reply, traceId } = await runAgentFlow({ 
        contactId, 
        accountId, 
        messageBody: effectiveBody,
        metaMessageId: payload.metaId,
      });
      const agentDuration = Date.now() - agentStart;

      if (!reply) {
        logger.warn(`Agent generated an empty reply for contact ${contactId}`);
        return;
      }

      // 4. Send Message via WhatsApp
      const sendResult = await sendWhatsAppMessage({
        account,
        to: contact.phone,
        body: reply
      });

      if (!sendResult.success) {
        throw new Error(`Failed to send AI reply: ${sendResult.error}`);
      }

      // 5. Persist AI Message
      const chatMsg = await prisma.chatMessage.create({
        data: {
          contactId: contact.id,
          accountId: account.id,
          fromMe: true,
          type: 'text',
          body: reply,
          status: 'sent',
          metaMessageId: sendResult.metaMessageId,
          timestamp: new Date(),
        },
      });

      // 6. Update Contact. lastReplyAt is the CUSTOMER's last message (24h window); don't touch it here.
      const updatedContact = await prisma.contact.update({
        where: { id: contact.id },
        data: { lastMessageAt: new Date() },
      });
      await prisma.activity.create({ data: { contactId: contact.id, type: 'SYSTEM', body: 'AI assistant replied automatically', metadata: { chatMessageId: chatMsg.id } } });

      // 7. Notify UI
      getIO()?.emit('new_message', {
        message: chatMsg,
        contact: updatedContact,
      });

      const totalDuration = Date.now() - start;
      logger.info(`✅ Agent replied in ${totalDuration}ms (AI Reasoning: ${agentDuration}ms)`, { correlationId, traceId });

    } catch (error) {
      logger.error(`Error in Agent Worker: ${error.message}`, { correlationId, persist: false });
      throw error;
    }
}

agentWorker.on('failed', (job, err) => {
  logger.error(`❌ Agent Job ${job.id} failed: ${err.message}`);
});

agentWorker.on('error', (err) => {
  if (err.message.includes('caller gone')) {
    logger.warn(`[Worker][agent-queue] Upstash connection closed (caller gone). BullMQ will automatically reconnect.`);
  } else {
    logger.error(`[Worker][agent-queue] Critical Error: ${err.message}`);
  }
});

logger.info('🚀 Agent Worker with Multimodal Intelligence Active');
