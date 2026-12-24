[System notice from Shore, not a message from {{user}}. Do not reply to the conversation.

{{user}} is compacting this conversation. {{#if keep}}The last {{#if one}}turn{{else}}{{keep}} turns{{/if}} will stay in context; everything before {{#if one}}it{{else}}them{{/if}}{{else}}All messages above{{/if}} will be removed and replaced at the start of the conversation with the handover you write now.

Write the handover in third-person, referring to yourself as {{char}} and {{user}} as {{user}}, without "I", "we", or "you". Include any information you want to have at hand straight away.

If there is an earlier handover, carry over anything from it that still matters since it will be replaced too. The compacted turns remain archived in `$SHORE_CHAT_LOGS`.{{#if focus}}

{{user}} asked this handover to focus on: {{focus}}{{/if}}

Reply with only:

{{#if label}}<label>one third-person sentence under 20 words summarizing the compacted turns</label>
{{/if}}<handover>
your handover here
</handover>]
