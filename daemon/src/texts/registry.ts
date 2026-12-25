import engine__idle_resume from "../../prompts/engine/idle_resume.md" with { type: "text" };
import engine__pin_cut from "../../prompts/engine/pin_cut.md" with { type: "text" };
import engine__pin_left_out from "../../prompts/engine/pin_left_out.md" with { type: "text" };
import engine__pinned_command from "../../prompts/engine/pinned_command.md" with { type: "text" };
import engine__pinned_file from "../../prompts/engine/pinned_file.md" with { type: "text" };
import engine__regenerate from "../../prompts/engine/regenerate.md" with { type: "text" };
import engine__current_thread from "../../prompts/engine/current_thread.md" with { type: "text" };
import engine__pinned_threads from "../../prompts/engine/pinned_threads.md" with { type: "text" };
import engine__recent_threads from "../../prompts/engine/recent_threads.md" with { type: "text" };
import engine__project_list from "../../prompts/engine/project_list.md" with { type: "text" };
import engine__reminders from "../../prompts/engine/reminders.md" with { type: "text" };
import engine__shell from "../../prompts/engine/shell.md" with { type: "text" };
import engine__thread_row from "../../prompts/engine/thread_row.md" with { type: "text" };
import engine__project_row from "../../prompts/engine/project_row.md" with { type: "text" };
import engine__reminder_row from "../../prompts/engine/reminder_row.md" with { type: "text" };
import engine__rows_left_out from "../../prompts/engine/rows_left_out.md" with { type: "text" };
import engine__thread_title from "../../prompts/engine/thread_title.md" with { type: "text" };
import engine__text_before_tools from "../../prompts/engine/text_before_tools.md" with { type: "text" };
import engine__project from "../../prompts/engine/project.md" with { type: "text" };
import engine__reminder_wake from "../../prompts/engine/reminder_wake.md" with { type: "text" };
import engine__reminder_wake_again from "../../prompts/engine/reminder_wake_again.md" with { type: "text" };
import engine__attempt_heading from "../../prompts/engine/attempt_heading.md" with { type: "text" };
import engine__attempt_mark from "../../prompts/engine/attempt_mark.md" with { type: "text" };
import engine__claude_agent_resume from "../../prompts/engine/claude_agent_resume.md" with { type: "text" };
import tools__results__tool_budget_spent from "../../prompts/tools/results/tool_budget_spent.md" with { type: "text" };
import agy__earlier_messages_open from "../../prompts/agy/earlier_messages_open.md" with { type: "text" };
import agy__earlier_messages_close from "../../prompts/agy/earlier_messages_close.md" with { type: "text" };
import agy__added_messages_open from "../../prompts/agy/added_messages_open.md" with { type: "text" };
import agy__added_messages_close from "../../prompts/agy/added_messages_close.md" with { type: "text" };
import agy__earlier_pictures from "../../prompts/agy/earlier_pictures.md" with { type: "text" };
import agy__goes_on from "../../prompts/agy/goes_on.md" with { type: "text" };
import agy__command_note from "../../prompts/agy/command_note.md" with { type: "text" };
import agy__read_note from "../../prompts/agy/read_note.md" with { type: "text" };
import agy__media_refusal from "../../prompts/agy/media_refusal.md" with { type: "text" };
import agy__call_abandoned from "../../prompts/agy/call_abandoned.md" with { type: "text" };
import agy__call_refused from "../../prompts/agy/call_refused.md" with { type: "text" };
import agy__reads_only_own from "../../prompts/agy/reads_only_own.md" with { type: "text" };
import agy__tool_guide from "../../prompts/agy/tool_guide.md" with { type: "text" };
import agy__tool_list_short from "../../prompts/agy/tool_list_short.md" with { type: "text" };
import agy__no_turn from "../../prompts/agy/no_turn.md" with { type: "text" };
import agy__no_result from "../../prompts/agy/no_result.md" with { type: "text" };
import agy__unknown_tool from "../../prompts/agy/unknown_tool.md" with { type: "text" };
import memory__compaction__handover from "../../prompts/memory/compaction/handover.md" with { type: "text" };
import memory__compaction__label from "../../prompts/memory/compaction/label.md" with { type: "text" };
import images__image_omitted from "../../prompts/images/image_omitted.md" with { type: "text" };
import images__in_message from "../../prompts/images/in_message.md" with { type: "text" };
import images__in_tool_result from "../../prompts/images/in_tool_result.md" with { type: "text" };
import images__type from "../../prompts/images/type.md" with { type: "text" };
import images__extension from "../../prompts/images/extension.md" with { type: "text" };
import images__no_data from "../../prompts/images/no_data.md" with { type: "text" };
import images__too_big from "../../prompts/images/too_big.md" with { type: "text" };
import images__changed from "../../prompts/images/changed.md" with { type: "text" };
import images__unreadable from "../../prompts/images/unreadable.md" with { type: "text" };
import images__not_uploaded from "../../prompts/images/not_uploaded.md" with { type: "text" };
import images__not_saved from "../../prompts/images/not_saved.md" with { type: "text" };
import images__request_cap from "../../prompts/images/request_cap.md" with { type: "text" };
import images__text_only from "../../prompts/images/text_only.md" with { type: "text" };
import images__from_tool from "../../prompts/images/from_tool.md" with { type: "text" };
import images__from_tool_one from "../../prompts/images/from_tool_one.md" with { type: "text" };
import read__lines from "../../prompts/tools/workspace/read/answers/lines.md" with { type: "text" };
import read__more from "../../prompts/tools/workspace/read/answers/more.md" with { type: "text" };
import read__end from "../../prompts/tools/workspace/read/answers/end.md" with { type: "text" };
import read__empty from "../../prompts/tools/workspace/read/answers/empty.md" with { type: "text" };
import read__past_end from "../../prompts/tools/workspace/read/answers/past_end.md" with { type: "text" };
import read__line_cut from "../../prompts/tools/workspace/read/answers/line_cut.md" with { type: "text" };
import read__binary from "../../prompts/tools/workspace/read/answers/binary.md" with { type: "text" };
import read__not_utf8 from "../../prompts/tools/workspace/read/answers/not_utf8.md" with { type: "text" };
import read__found from "../../prompts/tools/workspace/read/answers/found.md" with { type: "text" };
import read__found_folder from "../../prompts/tools/workspace/read/answers/found_folder.md" with { type: "text" };
import read__missing from "../../prompts/tools/workspace/read/answers/missing.md" with { type: "text" };
import read__folder_options from "../../prompts/tools/workspace/read/answers/folder_options.md" with { type: "text" };
import read__image_data from "../../prompts/tools/workspace/read/answers/image_data.md" with { type: "text" };
import read__text_options from "../../prompts/tools/workspace/read/answers/text_options.md" with { type: "text" };
import read__original_off from "../../prompts/tools/workspace/read/answers/original_off.md" with { type: "text" };
import read__original_image from "../../prompts/tools/workspace/read/answers/original_image.md" with { type: "text" };
import read__index_cut from "../../prompts/tools/workspace/read/answers/index_cut.md" with { type: "text" };
import read__folder from "../../prompts/tools/workspace/read/answers/folder.md" with { type: "text" };
import read__folder_cut from "../../prompts/tools/workspace/read/answers/folder_cut.md" with { type: "text" };
import read__folder_counts from "../../prompts/tools/workspace/read/answers/folder_counts.md" with { type: "text" };
import read__image from "../../prompts/tools/workspace/read/answers/image.md" with { type: "text" };
import read__video_frame from "../../prompts/tools/workspace/read/answers/video_frame.md" with { type: "text" };
import read__no_frame from "../../prompts/tools/workspace/read/answers/no_frame.md" with { type: "text" };
import read__sound_off from "../../prompts/tools/workspace/read/answers/sound_off.md" with { type: "text" };
import read__sound from "../../prompts/tools/workspace/read/answers/sound.md" with { type: "text" };
import read__sound_too_big from "../../prompts/tools/workspace/read/answers/sound_too_big.md" with { type: "text" };
import read__sound_unconverted from "../../prompts/tools/workspace/read/answers/sound_unconverted.md" with { type: "text" };
import read__video from "../../prompts/tools/workspace/read/answers/video.md" with { type: "text" };
import media__omitted from "../../prompts/media/omitted.md" with { type: "text" };
import media__not_taken from "../../prompts/media/not_taken.md" with { type: "text" };
import media__request_cap from "../../prompts/media/request_cap.md" with { type: "text" };
import media__from_tool from "../../prompts/media/from_tool.md" with { type: "text" };
import media__gone from "../../prompts/media/gone.md" with { type: "text" };
import read__not_reduced from "../../prompts/tools/workspace/read/answers/not_reduced.md" with { type: "text" };
import read__not_decoded from "../../prompts/tools/workspace/read/answers/not_decoded.md" with { type: "text" };
import read__md_images_off from "../../prompts/tools/workspace/read/answers/md_images_off.md" with { type: "text" };
import read__md_images_over from "../../prompts/tools/workspace/read/answers/md_images_over.md" with { type: "text" };
import read__md_image_failed from "../../prompts/tools/workspace/read/answers/md_image_failed.md" with { type: "text" };
import read__md_more_failed from "../../prompts/tools/workspace/read/answers/md_more_failed.md" with { type: "text" };
import read__md_more_images from "../../prompts/tools/workspace/read/answers/md_more_images.md" with { type: "text" };
import read__md_failed from "../../prompts/tools/workspace/read/answers/md_failed.md" with { type: "text" };
import read__md_nul from "../../prompts/tools/workspace/read/answers/md_nul.md" with { type: "text" };
import read__md_changed from "../../prompts/tools/workspace/read/answers/md_changed.md" with { type: "text" };
import mcp__unknown from "../../prompts/mcp/unknown.md" with { type: "text" };
import mcp__no_image from "../../prompts/mcp/no_image.md" with { type: "text" };
import mcp__no_audio from "../../prompts/mcp/no_audio.md" with { type: "text" };
import mcp__audio from "../../prompts/mcp/audio.md" with { type: "text" };
import mcp__image_type from "../../prompts/mcp/image_type.md" with { type: "text" };
import mcp__resource from "../../prompts/mcp/resource.md" with { type: "text" };
import mcp__resource_binary from "../../prompts/mcp/resource_binary.md" with { type: "text" };
import mcp__resource_empty from "../../prompts/mcp/resource_empty.md" with { type: "text" };
import mcp__resource_link from "../../prompts/mcp/resource_link.md" with { type: "text" };
import t__tools__common__dry_run from "../../prompts/tools/common/dry_run.md" with { type: "text" };
import t__tools__workspace__files__path_form from "../../prompts/tools/workspace/files/path_form.md" with { type: "text" };
import t__tools__workspace__files__no_workspace from "../../prompts/tools/workspace/files/no_workspace.md" with { type: "text" };
import t__tools__workspace__files__not_regular from "../../prompts/tools/workspace/files/not_regular.md" with { type: "text" };
import t__tools__workspace__files__too_big from "../../prompts/tools/workspace/files/too_big.md" with { type: "text" };
import t__tools__workspace__files__changed from "../../prompts/tools/workspace/files/changed.md" with { type: "text" };
import t__tools__workspace__files__kind_image from "../../prompts/tools/workspace/files/kind_image.md" with { type: "text" };
import t__tools__workspace__files__kind_markdown from "../../prompts/tools/workspace/files/kind_markdown.md" with { type: "text" };
import t__messages__sending__unreadable from "../../prompts/messages/sending/unreadable.md" with { type: "text" };
import t__messages__sending__too_big from "../../prompts/messages/sending/too_big.md" with { type: "text" };
import t__messages__sending__type from "../../prompts/messages/sending/type.md" with { type: "text" };
import t__tools__results__invalid_args from "../../prompts/tools/results/invalid_args.md" with { type: "text" };
import t__tools__results__io from "../../prompts/tools/results/io.md" with { type: "text" };
import t__tools__results__not_implemented from "../../prompts/tools/results/not_implemented.md" with { type: "text" };
import t__tools__results__timed_out from "../../prompts/tools/results/timed_out.md" with { type: "text" };
import t__tools__results__timed_out_unconfirmed from "../../prompts/tools/results/timed_out_unconfirmed.md" with { type: "text" };
import t__tools__results__stderr from "../../prompts/tools/results/stderr.md" with { type: "text" };
import t__tools__results__rejected from "../../prompts/tools/results/rejected.md" with { type: "text" };
import t__tools__results__background from "../../prompts/tools/results/background.md" with { type: "text" };
import t__tools__results__unreadable from "../../prompts/tools/results/unreadable.md" with { type: "text" };
import t__tools__results__not_offered from "../../prompts/tools/results/not_offered.md" with { type: "text" };
import t__tools__results__purged from "../../prompts/tools/results/purged.md" with { type: "text" };
import t__tools__results__media_unsaved from "../../prompts/tools/results/media_unsaved.md" with { type: "text" };
import t__tools__results__media_attached from "../../prompts/tools/results/media_attached.md" with { type: "text" };
import t__tools__results__media_failed from "../../prompts/tools/results/media_failed.md" with { type: "text" };
import t__tools__results__media_skipped from "../../prompts/tools/results/media_skipped.md" with { type: "text" };
import t__tools__results__media_left_out from "../../prompts/tools/results/media_left_out.md" with { type: "text" };
import t__tools__results__media_full from "../../prompts/tools/results/media_full.md" with { type: "text" };
import t__tools__results__media_reduced from "../../prompts/tools/results/media_reduced.md" with { type: "text" };
import t__tools__results__media_preview from "../../prompts/tools/results/media_preview.md" with { type: "text" };
import t__tools__results__media_tokens from "../../prompts/tools/results/media_tokens.md" with { type: "text" };
import t__tools__results__list_and_more from "../../prompts/tools/results/list_and_more.md" with { type: "text" };
import t__tools__results__output__bash from "../../prompts/tools/results/output/bash.md" with { type: "text" };
import t__mcp__errors__tool_error from "../../prompts/mcp/errors/tool_error.md" with { type: "text" };
import t__mcp__errors__request_failed from "../../prompts/mcp/errors/request_failed.md" with { type: "text" };
import t__mcp__errors__bad_arguments from "../../prompts/mcp/errors/bad_arguments.md" with { type: "text" };
import t__mcp__errors__cancelled from "../../prompts/mcp/errors/cancelled.md" with { type: "text" };
import t__mcp__errors__unavailable from "../../prompts/mcp/errors/unavailable.md" with { type: "text" };
import t__tools__arguments__schema__json from "../../prompts/tools/arguments/schema/json.md" with { type: "text" };
import t__tools__arguments__schema__not_object from "../../prompts/tools/arguments/schema/not_object.md" with { type: "text" };
import t__tools__arguments__schema__missing from "../../prompts/tools/arguments/schema/missing.md" with { type: "text" };
import t__tools__arguments__schema__extra from "../../prompts/tools/arguments/schema/extra.md" with { type: "text" };
import t__tools__arguments__schema__type from "../../prompts/tools/arguments/schema/type.md" with { type: "text" };
import t__tools__arguments__schema__enum from "../../prompts/tools/arguments/schema/enum.md" with { type: "text" };
import t__tools__arguments__schema__format from "../../prompts/tools/arguments/schema/format.md" with { type: "text" };
import t__tools__arguments__schema__other from "../../prompts/tools/arguments/schema/other.md" with { type: "text" };
import t__engine__pins__output_cut from "../../prompts/engine/pins/output_cut.md" with { type: "text" };
import t__engine__pins__killed from "../../prompts/engine/pins/killed.md" with { type: "text" };
import t__engine__pins__exit_status from "../../prompts/engine/pins/exit_status.md" with { type: "text" };
import t__engine__pins__timed_out from "../../prompts/engine/pins/timed_out.md" with { type: "text" };
import t__engine__pins__not_run from "../../prompts/engine/pins/not_run.md" with { type: "text" };
import t__engine__pins__silent from "../../prompts/engine/pins/silent.md" with { type: "text" };
import t__engine__pins__file_unshown from "../../prompts/engine/pins/file_unshown.md" with { type: "text" };
import t__engine__pins__file_cut from "../../prompts/engine/pins/file_cut.md" with { type: "text" };
import t__engine__pins__is_picture from "../../prompts/engine/pins/is_picture.md" with { type: "text" };
import t__engine__pins__not_utf8 from "../../prompts/engine/pins/not_utf8.md" with { type: "text" };
import t__engine__pins__no_index from "../../prompts/engine/pins/no_index.md" with { type: "text" };
import t__engine__pins__not_file from "../../prompts/engine/pins/not_file.md" with { type: "text" };
import t__engine__pins__missing from "../../prompts/engine/pins/missing.md" with { type: "text" };
import t__engine__pins__too_big from "../../prompts/engine/pins/too_big.md" with { type: "text" };
import t__engine__pins__not_text from "../../prompts/engine/pins/not_text.md" with { type: "text" };
import t__engine__pins__too_many from "../../prompts/engine/pins/too_many.md" with { type: "text" };
import t__tools__answers__bash_command_form from "../../prompts/tools/answers/bash_command_form.md" with { type: "text" };
import t__tools__answers__bash_workdir_form from "../../prompts/tools/answers/bash_workdir_form.md" with { type: "text" };
import t__tools__answers__bash_not_run from "../../prompts/tools/answers/bash_not_run.md" with { type: "text" };
import t__tools__answers__workspace_not_made from "../../prompts/tools/answers/workspace_not_made.md" with { type: "text" };
import t__tools__answers__check_timed_out from "../../prompts/tools/answers/check_timed_out.md" with { type: "text" };
import t__tools__answers__check_not_run from "../../prompts/tools/answers/check_not_run.md" with { type: "text" };
import t__tools__answers__check_failed from "../../prompts/tools/answers/check_failed.md" with { type: "text" };
import t__tools__answers__check_cut from "../../prompts/tools/answers/check_cut.md" with { type: "text" };
import t__tools__workspace__names__many from "../../prompts/tools/workspace/names/many.md" with { type: "text" };
import t__tools__workspace__names__none from "../../prompts/tools/workspace/names/none.md" with { type: "text" };
import t__tools__workspace__names__not_shown from "../../prompts/tools/workspace/names/not_shown.md" with { type: "text" };
import t__tools__workspace__names__picture from "../../prompts/tools/workspace/names/picture.md" with { type: "text" };
import t__tools__workspace__names__picture_or_video from "../../prompts/tools/workspace/names/picture_or_video.md" with { type: "text" };
import t__tools__workspace__names__no_file from "../../prompts/tools/workspace/names/no_file.md" with { type: "text" };
import t__tools__workspace__names__tried_as from "../../prompts/tools/workspace/names/tried_as.md" with { type: "text" };
import t__tools__workspace__names__link_failed from "../../prompts/tools/workspace/names/link_failed.md" with { type: "text" };
import t__messages__sending__unsearched from "../../prompts/messages/sending/unsearched.md" with { type: "text" };
import t__messages__sending__failed from "../../prompts/messages/sending/failed.md" with { type: "text" };
import t__messages__sending__problem from "../../prompts/messages/sending/problem.md" with { type: "text" };
import t__tools__threads__threads__answers__exists from "../../prompts/tools/threads/threads/answers/exists.md" with { type: "text" };
import t__tools__threads__threads__answers__not_found from "../../prompts/tools/threads/threads/answers/not_found.md" with { type: "text" };
import t__tools__self__file_command_empty from "../../prompts/tools/self/file_command_empty.md" with { type: "text" };
import t__tools__self__file_command_lines from "../../prompts/tools/self/file_command_lines.md" with { type: "text" };
import t__tools__self__file_path_empty from "../../prompts/tools/self/file_path_empty.md" with { type: "text" };
import t__tools__self__file_leaves from "../../prompts/tools/self/file_leaves.md" with { type: "text" };
import t__tools__self__file_bang from "../../prompts/tools/self/file_bang.md" with { type: "text" };
import t__tools__self__files_too_many from "../../prompts/tools/self/files_too_many.md" with { type: "text" };
import t__tools__self__files_no_bash from "../../prompts/tools/self/files_no_bash.md" with { type: "text" };
import t__tools__self__file_in_prompt from "../../prompts/tools/self/file_in_prompt.md" with { type: "text" };
import t__tools__self__files_unloadable from "../../prompts/tools/self/files_unloadable.md" with { type: "text" };
import messages__earlier_not_shown from "../../prompts/messages/earlier_not_shown.md" with { type: "text" };
import messages__handed_over from "../../prompts/messages/handed_over.md" with { type: "text" };
import messages__opened_by_you from "../../prompts/messages/opened_by_you.md" with { type: "text" };
import messages__picture_gone from "../../prompts/messages/picture_gone.md" with { type: "text" };
import messages__reply_failed from "../../prompts/messages/reply_failed.md" with { type: "text" };
import messages__reply_failed_tool from "../../prompts/messages/reply_failed_tool.md" with { type: "text" };
import messages__embed_not_sent from "../../prompts/messages/embed_not_sent.md" with { type: "text" };
import messages__embed_sent from "../../prompts/messages/embed_sent.md" with { type: "text" };
import messages__picture from "../../prompts/messages/picture.md" with { type: "text" };
import messages__attachment from "../../prompts/messages/attachment.md" with { type: "text" };
import messages__attachment_gone from "../../prompts/messages/attachment_gone.md" with { type: "text" };
import messages__pictures_not_sent from "../../prompts/messages/pictures_not_sent.md" with { type: "text" };
import messages__sent_picture from "../../prompts/messages/sent_picture.md" with { type: "text" };
import messages__prompt_changes from "../../prompts/messages/prompt_changes.md" with { type: "text" };
import messages__time_later from "../../prompts/messages/time_later.md" with { type: "text" };
import messages__time from "../../prompts/messages/time.md" with { type: "text" };
import messages__wake_turn from "../../prompts/messages/wake_turn.md" with { type: "text" };
import tools__bash__bash from "../../prompts/tools/bash/bash.md" with { type: "text" };
import tools__bash__command from "../../prompts/tools/bash/command.md" with { type: "text" };
import tools__bash__workdir from "../../prompts/tools/bash/workdir.md" with { type: "text" };
import tools__results__output_cut from "../../prompts/tools/results/output_cut.md" with { type: "text" };
import tools__results__prompt_reload from "../../prompts/tools/results/prompt_reload.md" with { type: "text" };
import tools__results__result_cut from "../../prompts/tools/results/result_cut.md" with { type: "text" };
import tools__results__start_refused from "../../prompts/tools/results/start_refused.md" with { type: "text" };
import tools__workspace__read__file_path from "../../prompts/tools/workspace/read/file_path.md" with { type: "text" };
import tools__workspace__read__limit from "../../prompts/tools/workspace/read/limit.md" with { type: "text" };
import tools__workspace__read__offset from "../../prompts/tools/workspace/read/offset.md" with { type: "text" };
import tools__workspace__read__original from "../../prompts/tools/workspace/read/original.md" with { type: "text" };
import tools__workspace__read__read from "../../prompts/tools/workspace/read/read.md" with { type: "text" };
import values__exact_length from "../../prompts/values/exact_length.md" with { type: "text" };
import values__length from "../../prompts/values/length.md" with { type: "text" };
import values__weekday from "../../prompts/values/weekday.md" with { type: "text" };
import t__tools__self__thread_started from "../../prompts/tools/self/thread_started.md" with { type: "text" };
import t__tools__self__thread_no_text from "../../prompts/tools/self/thread_no_text.md" with { type: "text" };
import t__tools__self__reminder_set from "../../prompts/tools/self/reminder_set.md" with { type: "text" };
import t__tools__self__reminder_line from "../../prompts/tools/self/reminder_line.md" with { type: "text" };
import t__tools__self__reminder_none from "../../prompts/tools/self/reminder_none.md" with { type: "text" };
import t__tools__self__reminder_cancelled from "../../prompts/tools/self/reminder_cancelled.md" with { type: "text" };
import t__tools__self__reminder_id_form from "../../prompts/tools/self/reminder_id_form.md" with { type: "text" };
import t__tools__self__reminder_no_when from "../../prompts/tools/self/reminder_no_when.md" with { type: "text" };
import t__tools__self__when_form from "../../prompts/tools/self/when_form.md" with { type: "text" };
import t__tools__self__when_past from "../../prompts/tools/self/when_past.md" with { type: "text" };
import t__tools__self__every_form from "../../prompts/tools/self/every_form.md" with { type: "text" };
import t__tools__self__note_empty from "../../prompts/tools/self/note_empty.md" with { type: "text" };
import t__tools__self__note_long from "../../prompts/tools/self/note_long.md" with { type: "text" };
import t__tools__self__reminder_not_found from "../../prompts/tools/self/reminder_not_found.md" with { type: "text" };
import t__tools__self__reminder_changed from "../../prompts/tools/self/reminder_changed.md" with { type: "text" };
import t__tools__self__reminder_unchanged from "../../prompts/tools/self/reminder_unchanged.md" with { type: "text" };
import t__tools__self__reminder_edit_nothing from "../../prompts/tools/self/reminder_edit_nothing.md" with { type: "text" };
import t__tools__self__project_made from "../../prompts/tools/self/project_made.md" with { type: "text" };
import t__tools__self__project_changed from "../../prompts/tools/self/project_changed.md" with { type: "text" };
import t__tools__self__change_name from "../../prompts/tools/self/change_name.md" with { type: "text" };
import t__tools__self__change_instructions from "../../prompts/tools/self/change_instructions.md" with { type: "text" };
import t__tools__self__change_files from "../../prompts/tools/self/change_files.md" with { type: "text" };
import t__tools__self__change_folder from "../../prompts/tools/self/change_folder.md" with { type: "text" };
import t__tools__self__folder_long from "../../prompts/tools/self/folder_long.md" with { type: "text" };
import t__tools__self__folder_control from "../../prompts/tools/self/folder_control.md" with { type: "text" };
import t__tools__self__folder_not_found from "../../prompts/tools/self/folder_not_found.md" with { type: "text" };
import t__tools__self__project_unchanged from "../../prompts/tools/self/project_unchanged.md" with { type: "text" };
import t__tools__self__project_line from "../../prompts/tools/self/project_line.md" with { type: "text" };
import t__tools__self__project_none from "../../prompts/tools/self/project_none.md" with { type: "text" };
import t__tools__self__project_no_name from "../../prompts/tools/self/project_no_name.md" with { type: "text" };
import t__tools__self__name_empty from "../../prompts/tools/self/name_empty.md" with { type: "text" };
import t__tools__self__name_long from "../../prompts/tools/self/name_long.md" with { type: "text" };
import t__tools__self__name_control from "../../prompts/tools/self/name_control.md" with { type: "text" };
import t__tools__self__project_not_found from "../../prompts/tools/self/project_not_found.md" with { type: "text" };
import t__tools__self__project_exists from "../../prompts/tools/self/project_exists.md" with { type: "text" };
import t__tools__self__project_archived from "../../prompts/tools/self/project_archived.md" with { type: "text" };
import t__tools__self__unavailable from "../../prompts/tools/self/unavailable.md" with { type: "text" };

export interface TextSpec {
  name: string;
  shipped: string;
  where: string;
  values: Readonly<Record<string, string>>;
  required: boolean;
}

function text(name: string, shipped: string, where: string, values: Record<string, string> = {}, required = false): TextSpec {
  return { name, shipped: shipped.endsWith("\n") ? shipped.slice(0, -1) : shipped, where, values, required };
}

function must(name: string, shipped: string, where: string, values: Record<string, string> = {}): TextSpec {
  return text(name, shipped, where, values, true);
}

const WHEN = "formatted timestamp (e.g. Friday 2026-10-30 · 12:00 PM) using the weekday template";
const LENGTH = "rounded duration from the length template (e.g. 5 minutes, about an hour, 3 days)";
const EXACT = "formatted duration from the exact_length template";

export const MESSAGE_TEXTS: readonly TextSpec[] = [
  text("picture", messages__picture, "Inserted before an attached user image (naming its file path) and used as its placeholder in chat logs.", { path: "image file path, or filename in chat logs once evicted from cache" }),
  text("embed_sent", messages__embed_sent, "Placeholder in chat logs for an image or video embedded in a character reply.", { name: "filename", video: "set for videos" }),
  text("embed_not_sent", messages__embed_not_sent, "Placeholder in chat logs for an embedded image or video that failed to send.", { name: "filename from the message", video: "set for videos" }),
  must("attachment", messages__attachment, "Inserted before a user message for each non-image file attachment (path only; file contents are not sent inline).", { name: "original filename", path: "cached file path (omitted in chat logs once evicted)" }),
  must("attachment_gone", messages__attachment_gone, "Replaces attachment once the cached file has been evicted.", { name: "original filename" }),
  must("picture_gone", messages__picture_gone, "Replaces an attached user image or tool-result image once the cached file has been evicted.", { name: "image filename" }),
  text("time", messages__time, "Timestamp prepended to a user message when chat.user_timestamps triggers.", { now: WHEN }),
  text("time_later", messages__time_later, "Timestamp prepended to a user message after an idle gap of at least 30 minutes.", {
    gap: "elapsed time from the length template (e.g. about an hour, 3 hours, about a day)",
    now: WHEN,
    last_thread: "ID of the previous thread the user was active in, if different",
    last_length: `elapsed time since activity in that thread: ${LENGTH}`,
  }),
  text("prompt_changes", messages__prompt_changes, "Prepended to the first user message after the prompt cache expires in a thread on a Claude model, whose system prompt stays as first sent.", { changes: "changed lines of each workspace file and the project, under its name" }),
  text("pictures_not_sent", messages__pictures_not_sent, "Prepended to the next user message when embedded images in the character's previous reply failed to send.", { pictures: "newline-separated list of failed embeds (- name: reason)" }),
  must("earlier_not_shown", messages__earlier_not_shown, "Inserted when earlier turns are truncated from context without a handover, or when turns were truncated after a handover."),
  must("handed_over", messages__handed_over, "Prepended at the start of a compacted thread (before the first user message, or as its own user turn if the character spoke first).", { handover: "compaction handover text (including any user edits)" }),
  must("opened_by_you", messages__opened_by_you, "Synthetic opening user turn when a conversation begins with a character message."),
  must("wake_turn", messages__wake_turn, "Synthetic user turn inserted before an autonomous wake message.", { at: `timestamp (omitted if chat.user_timestamps is never): ${WHEN}` }),
  text("reply_failed", messages__reply_failed, "Appended to a partial character reply that failed mid-generation."),
  must("reply_failed_tool", messages__reply_failed_tool, "Placeholder tool result for a tool call in a reply that failed before the tool returned."),
  must("sent_picture", messages__sent_picture, "Text placeholder for an image sent by the character when the image itself is not resent.", { caption: "image caption, if present" }),
  text("regenerate", engine__regenerate, "Temporary note injected after the last message during reply regeneration.", {
    user: "user display name",
    take: "set when the user requested an alternative take",
    reason: "user feedback for rejecting the previous attempt, if provided",
    attempts: "formatted earlier attempts",
  }),
  must("attempt_heading", engine__attempt_heading, "Header line for each earlier attempt inside the regenerate note.", { position: "1-based attempt number", shown: "set for the attempt currently shown to the user", user: "user display name" }),
  must("attempt_mark", engine__attempt_mark, "Feedback line for a like or dislike on an earlier attempt inside the regenerate note.", { user: "user display name", like: "set for a like (unset for a dislike)", phrase: "highlighted phrase, if the mark targets specific text", reason: "tags and/or written reason, if provided" }),
];

const DAY = (name: string): string => `set on ${name}`;

export const VALUE_TEXTS: readonly TextSpec[] = [
  text("length", values__length, "Rounded relative duration used in timestamps and status summaries. Exactly one bucket variable is set.", {
    a_minute: "set when rounded to 1 minute or less",
    minutes: "rounded minutes (2 to 59)",
    about_an_hour: "set for 1 to 1.5 hours (or from 30 minutes in time_later gaps)",
    hours: "rounded hours (2 to 18)",
    about_a_day: "set for 18 to 36 hours",
    days: "rounded days (36+ hours)",
  }),
  text("exact_length", values__exact_length, "Exact configured duration (e.g. project command timeout). One of seconds, minutes, or hours is set.", {
    seconds: "seconds (under 1 minute)",
    minutes: "whole minutes (1+ minutes, not a whole hour)",
    hours: "whole hours",
    one: "set when the numeric value is 1",
  }),
  text("weekday", values__weekday, "Day name used in timestamps sent to the model. Exactly one day variable is set.", {
    sunday: DAY("Sunday"),
    monday: DAY("Monday"),
    tuesday: DAY("Tuesday"),
    wednesday: DAY("Wednesday"),
    thursday: DAY("Thursday"),
    friday: DAY("Friday"),
    saturday: DAY("Saturday"),
  }),
];

export const SYSTEM_TEXTS: readonly TextSpec[] = [
  text("current_thread", engine__current_thread, "System prompt part `current_thread`: the active thread and its project.", {
    thread: "current thread ID",
    label: "current thread label, if set",
    project: "current project name, if in a project",
  }),
  text("pinned_threads", engine__pinned_threads, "System prompt part `pinned_threads`: the pinned threads.", { user: "user display name", written: `when the list was read: ${WHEN}`, threads: "pinned threads list (thread_row lines), if any" }),
  text("recent_threads", engine__recent_threads, "System prompt part `recent_threads`: the latest threads outside projects.", { written: `when the list was read: ${WHEN}`, threads: "recent non-project threads (thread_row lines), if any" }),
  text("project_list", engine__project_list, "System prompt part `project_list`: every project that isn't archived.", { written: `when the list was read: ${WHEN}`, projects: "projects list (project_row lines), if any" }),
  text("reminders", engine__reminders, "System prompt part `reminders`: the upcoming reminders.", { written: `when the list was read: ${WHEN}`, reminders: "upcoming reminders (reminder_row lines), if any" }),
  text("shell", engine__shell, "System prompt part `shell`: reference for $SHORE_CHAT_LOGS and shore self commands. Only for characters with bash.", { user: "user display name" }),
  text("thread_row", engine__thread_row, "Single thread entry in `pinned_threads` and `recent_threads`.", { thread: "thread ID", label: "thread label, if set", project: "project name, if in a project", when: `last activity time: ${WHEN}` }),
  text("project_row", engine__project_row, "Single project entry in `project_list`.", { name: "project name", folder: "folder name, if set", count: "thread count", one: "set when count is 1", newest: "label of the newest thread", when: `last activity time of the newest thread: ${WHEN}` }),
  text("reminder_row", engine__reminder_row, "Single reminder entry in `reminders`.", { id: "reminder ID", when: `next due time: ${WHEN}`, every: "recurrence interval (e.g. 1d, 2h), if recurring", project: "project name, if set", note: "reminder note (single line, truncated)", failed: "last check failure message (single line, truncated), if any", failed_at: `time of last check failure: ${WHEN}`, wake_failed: "last wake failure message (single line, truncated), if a retry is pending", wake_failed_at: `time of last wake failure: ${WHEN}` }),
  text("rows_left_out", engine__rows_left_out, "Overflow line shown when more threads or reminders exist than are listed.", { count: "number of omitted items" }),
  must("reminder_wake", engine__reminder_wake, "Opening message delivered when a reminder wakes the character in a new thread.", {
    id: "reminder ID",
    now: `time the reminder came due: ${WHEN}`,
    set: `time the reminder was created: ${WHEN}`,
    from: "source thread ID where the reminder was set, if any",
    every: "recurrence interval (e.g. 1d, 2h), if recurring",
    changed: `time the reminder was last changed, if it was: ${WHEN}`,
    by_user: "set when the user made that change",
    late: `current time, if an earlier wake attempt failed: ${WHEN}`,
    problem: "why that attempt failed",
    check: "check command, if set",
    failed: "check failure message, if it failed (one-shot reminders only)",
    note: "reminder note",
    output: "check command output, if the reminder has a check",
    project: "project name, if the reminder belongs to a project",
    user: "user display name",
  }),
  must("reminder_wake_again", engine__reminder_wake_again, "Message delivered when a reminder wakes the character again after a wake was cut off partway.", {
    id: "reminder ID",
    now: `current time: ${WHEN}`,
    problem: "why the earlier wake was cut off, if known",
  }),
  text("project", engine__project, "System prompt project section included for threads belonging to a project.", { name: "project name", instructions: "project instructions, if set", files: "set when the project has pinned files or commands" }),
  text("pinned_file", engine__pinned_file, "Pinned workspace file block inside the project section.", { path: "file path", content: "file contents, if present and non-empty" }),
  text("pinned_command", engine__pinned_command, "Pinned command output block inside the project section.", { command: "shell command", output: "command output once executed" }),
  text("pin_left_out", engine__pin_left_out, "Placeholder when a pinned project file or command output is omitted due to the total size limit.", { limit: "total project files size limit (e.g. 128 KB)", path: "file path (unset for commands)" }),
  text("pin_cut", engine__pin_cut, "Truncation notice when a pinned project file or command output is cut off by the total size limit.", { limit: "total project files size limit (e.g. 128 KB)", path: "file path (unset for commands)" }),
  text("text_before_tools", engine__text_before_tools, "System prompt part `text_before_tools`. Only for tool-enabled characters on Claude models that summarize pre-tool text (Fable 5+, Mythos 5.1+, Opus/Sonnet 5.5+).", { user: "user display name" }),
];

export const OTHER_TEXTS: readonly TextSpec[] = [
  text("result_cut", tools__results__result_cut, "Truncation marker inserted in oversized tool results.", {
    tail: "trailing characters kept after the marker, if any",
    left_out: "number of omitted characters",
    total: "original total character count",
    lines: "omitted line count (e.g. 1 line, 12 lines) when cut on line boundaries",
    head: "leading characters kept before the marker",
  }),
  text("prompt_reload", tools__results__prompt_reload, "Appended to a tool result when it modifies a prompt file in the workspace.", { files: "comma-separated modified file paths" }),
  must("start_refused", tools__results__start_refused, "Error returned by shore self thread new when embedded images in the opening message cannot be sent.", { pictures: "newline-separated list of failed embeds (- name: reason)" }),
  must("handover", memory__compaction__handover, "Compaction prompt appended as a user turn to generate the thread handover (parsed from <handover>...</handover>, or full reply).", { char: "character name", user: "user display name", keep: "number of retained recent turns, if non-zero", one: "set when keep is 1", focus: "user-provided compaction focus, if any", label: "set when a <label>...</label> summary should also be generated" }),
  must("label", memory__compaction__label, "Prompt sent after an archived segment transcript to generate a short segment label (when no handover produced one).", { char: "character name", user: "user display name", cut: "set when any message or the transcript was truncated" }),
  must("thread_title", engine__thread_title, "Prompt sent after a thread transcript to generate or refresh a sidebar title.", { char: "character name", user: "user display name", cut: "set when any message or the transcript was truncated", latest: "set when refreshing a title from recent messages" }),
  must("idle_resume", engine__idle_resume, "Synthetic user turn used for cache keepalive requests when a thread has no messages yet."),
  must("claude_agent_resume", engine__claude_agent_resume, "Internal user prompt sent on claude_agent when resuming a turn after tool results (stripped from history by Shore's context filter)."),
  text("output_cut", tools__results__output_cut, "Appended to bash stdout or stderr when output exceeds the 1 MB capture cap."),
];

const OMITTED = "omission reason from one of the image_* templates";

export const IMAGE_TEXTS: readonly TextSpec[] = [
  text("image_omitted", images__image_omitted, "Placeholder for an image that cannot be sent to the model.", { image: "image filename, or image_in_message / image_in_tool_result", reason: OMITTED }),
  text("image_in_message", images__in_message, "Fallback label in image_omitted for an unnamed image in a message."),
  text("image_in_tool_result", images__in_tool_result, "Fallback label in image_omitted for an unnamed image in a tool result."),
  text("image_type", images__type, "Reason in image_omitted for an unsupported image MIME type.", { type: "MIME type, if known" }),
  text("image_extension", images__extension, "Reason in image_omitted for an unsupported image file extension.", { extension: "file extension (e.g. .bmp), if present" }),
  text("image_no_data", images__no_data, "Reason in image_omitted when an image payload is empty."),
  text("image_too_big", images__too_big, "Reason in image_omitted when an image exceeds the size limit.", { bytes: "actual size in bytes", limit: "maximum allowed bytes" }),
  text("image_changed", images__changed, "Reason in image_omitted when a cached image file changed on disk."),
  text("image_unreadable", images__unreadable, "Reason in image_omitted when an image file cannot be read.", { error: "error message" }),
  text("image_not_uploaded", images__not_uploaded, "Reason in image_omitted when a referenced upload was missing from the client request."),
  text("image_not_saved", images__not_saved, "Reason in image_omitted when Shore failed to save an uploaded image."),
  text("image_request_cap", images__request_cap, "Reason in image_omitted for older images dropped to stay within the per-request image cap.", { images: "maximum images per request", chars: "maximum total base64 characters" }),
  text("image_text_only", images__text_only, "Reason in image_omitted when the target model does not accept image input.", { model: "provider/model identifier" }),
  text("image_from_tool", images__from_tool, "Header before tool-result images on providers that place them in a follow-up user message (OpenAI, AI SDK).", { tool: "tool name, if known", id: "tool call ID" }),
  text("image_from_tool_one", images__from_tool_one, "Header before each tool-result image on pre-Gemini-3 models.", { tool: "tool name (or call ID if unknown)", id: "tool call ID" }),
];

export const MEDIA_TEXTS: readonly TextSpec[] = [
  text("media_omitted", media__omitted, "Placeholder for audio or video that cannot be sent to the model.", { type: "MIME type (e.g. audio/mpeg)", video: "set for video", reason: "reason from media_not_taken or media_request_cap" }),
  text("media_not_taken", media__not_taken, "Reason in media_omitted when the target model does not support that audio/video MIME type.", { model: "provider/model identifier" }),
  text("media_request_cap", media__request_cap, "Reason in media_omitted for older audio/video dropped to stay within the per-request budget.", { chars: "maximum total base64 characters" }),
  text("media_from_tool", media__from_tool, "Header before tool-result audio or video on providers that send it as a separate part or message.", { video: "set for video", tool: "tool name (or call ID if unknown)", id: "tool call ID" }),
  must("media_gone", media__gone, "Placeholder for tool-result audio or video once evicted from cache.", { video: "set for video", name: "cached filename" }),
];

const READ_PATH = "file path";
const READ_LIST = "comma-separated image names (with overflow count)";

export const READ_TEXTS: readonly TextSpec[] = [
  text("read_lines", read__lines, "Header line of a text read result.", { path: READ_PATH, from: "first line number", to: "last line number" }),
  text("read_more", read__more, "Footer line of a partial text read result.", { offset: "next starting line number", limit: "line limit used" }),
  text("read_end", read__end, "Footer line when a text read reaches end of file."),
  must("read_empty", read__empty, "Result returned when reading an empty file.", { path: READ_PATH }),
  must("read_past_end", read__past_end, "Result returned when offset is past the end of the file.", { path: READ_PATH, offset: "requested offset" }),
  text("read_line_cut", read__line_cut, "Suffix on a line truncated for exceeding the per-line character limit.", { chars: "characters shown" }),
  must("read_binary", read__binary, "Error returned when reading an unsupported binary file.", { path: READ_PATH }),
  must("read_not_utf8", read__not_utf8, "Error returned when reading a file that is not valid UTF-8.", { path: READ_PATH }),
  text("read_found", read__found, "Notice prepended when a missing plain path resolved via wikilink name lookup.", { asked: "requested path", link: "matched wikilink" }),
  text("read_found_folder", read__found_folder, "Notice prepended when a directory path without a trailing slash matched a file by name.", { asked: "requested path", link: "matched wikilink" }),
  must("read_missing", read__missing, "Error returned when a path does not exist and name lookup finds no match.", { path: READ_PATH, why: "name-lookup error detail" }),
  must("read_folder_options", read__folder_options, "Error returned when offset, limit, or original is passed for a directory."),
  must("read_image_data", read__image_data, "Error returned when a file with an image extension contains invalid or unsupported image data.", { path: READ_PATH }),
  must("read_text_options", read__text_options, "Error returned when offset or limit is passed for a non-text file."),
  must("read_original_off", read__original_off, "Error returned when original: true is passed while images.read.allow_original is false."),
  must("read_original_image", read__original_image, "Error returned when original: true is passed for a non-image file."),
  text("read_index_cut", read__index_cut, "Note appended after a directory's INDEX.md when the directory listing does not fit.", { folder: "directory path" }),
  text("read_folder", read__folder, "Header line of a directory listing.", { path: "directory path" }),
  text("read_folder_cut", read__folder_cut, "Footer line when a directory listing is truncated.", { entries: "number of entries shown", one: "set when count is 1" }),
  text("read_folder_counts", read__folder_counts, "Summary line at the bottom of a directory listing.", { folders: "formatted directory count (e.g. 1 folder, 3 folders)", files: "formatted file count (e.g. 1 file, 3 files)", hidden: "count of omitted hidden entries, if any" }),
  text("read_image", read__image, "Metadata line returned with an image read.", { path: READ_PATH, type: "MIME type (e.g. image/png)", width: "width in pixels", height: "height in pixels", bytes: "file size in bytes" }),
  text("read_video", read__video, "Metadata line returned with a full video read.", { path: READ_PATH, type: "MIME type (e.g. video/mp4)", bytes: "file size in bytes" }),
  text("read_video_frame", read__video_frame, "Metadata line returned when a video falls back to its first frame.", { path: READ_PATH, type: "MIME type (e.g. video/mp4)", bytes: "file size in bytes", limit: "byte limit, set when fallback was caused by file size" }),
  must("read_no_frame", read__no_frame, "Error returned when ffmpeg cannot extract a video's first frame.", { path: READ_PATH, type: "MIME type (e.g. video/mp4)", bytes: "file size in bytes" }),
  must("read_sound_off", read__sound_off, "Error returned when reading audio for a model without audio input support.", { path: READ_PATH, type: "MIME type (e.g. audio/mpeg)", bytes: "file size in bytes" }),
  text("read_sound", read__sound, "Metadata line returned with an audio read.", { path: READ_PATH, type: "MIME type (e.g. audio/mpeg)", bytes: "file size in bytes", converted: "set when transcoded to MP3" }),
  must("read_sound_too_big", read__sound_too_big, "Error returned when an audio file exceeds the size limit even after MP3 transcoding.", { path: READ_PATH, type: "MIME type (e.g. audio/mpeg)", bytes: "file size in bytes", limit: "maximum allowed bytes" }),
  must("read_sound_unconverted", read__sound_unconverted, "Error returned when ffmpeg fails to transcode an audio file to MP3.", { path: READ_PATH, type: "MIME type (e.g. audio/mpeg)", bytes: "file size in bytes" }),
  must("read_not_reduced", read__not_reduced, "Error returned when an image cannot be resized within configured limits.", { path: READ_PATH, error: "error message" }),
  must("read_not_decoded", read__not_decoded, "Error returned when an image cannot be decoded.", { path: READ_PATH }),
  text("read_md_images_off", read__md_images_off, "Note appended to a Markdown read when inline images are disabled.", { images: READ_LIST }),
  text("read_md_images_over", read__md_images_over, "Note appended to a Markdown read for images skipped due to the inline image byte budget.", { images: READ_LIST, bytes: "inline image byte budget" }),
  text("read_md_image_failed", read__md_image_failed, "Note appended to a Markdown read for each embedded image that failed to load.", { image: "image reference from the Markdown file", error: "error message" }),
  text("read_md_more_failed", read__md_more_failed, "Overflow note when more Markdown images failed than are listed individually.", { count: "number of additional failed images" }),
  text("read_md_more_images", read__md_more_images, "Note appended to a Markdown read when more images appear than the per-read cap.", { count: "number of skipped images", max: "maximum images expanded per read" }),
  text("read_md_failed", read__md_failed, "Note appended to a Markdown read when inline image expansion fails overall.", { error: "error message" }),
  must("read_md_nul", read__md_nul, "Error detail when an embedded Markdown image path contains a NUL byte."),
  must("read_md_changed", read__md_changed, "Error detail when a Markdown file changes on disk while expanding images."),
];

const MCP_TYPE = "MIME type, if provided by the server";
const MCP_SIZE = "formatted size (e.g. 512 bytes, 1.2 MB)";
const MCP_URI = "resource URI, if provided by the server";

export const MCP_TEXTS: readonly TextSpec[] = [
  text("mcp_unknown", mcp__unknown, "Placeholder in an MCP tool result for an unsupported content block type.", { type: "block type reported by the server, if any" }),
  text("mcp_no_image", mcp__no_image, "Placeholder in an MCP tool result for an empty image block."),
  text("mcp_no_audio", mcp__no_audio, "Placeholder in an MCP tool result for an empty audio block."),
  text("mcp_audio", mcp__audio, "Placeholder in an MCP tool result for audio content (not forwarded by Shore).", { type: MCP_TYPE, size: MCP_SIZE }),
  text("mcp_image_type", mcp__image_type, "Placeholder in an MCP tool result for an image with an unsupported MIME type.", { type: MCP_TYPE }),
  text("mcp_resource", mcp__resource, "Wrapper for a text resource returned by an MCP tool.", { uri: MCP_URI, text: "resource text" }),
  text("mcp_resource_binary", mcp__resource_binary, "Placeholder in an MCP tool result for a non-text, non-image binary resource.", { uri: MCP_URI, type: MCP_TYPE, size: MCP_SIZE }),
  text("mcp_resource_empty", mcp__resource_empty, "Placeholder in an MCP tool result for an empty resource.", { uri: MCP_URI }),
  text("mcp_resource_link", mcp__resource_link, "Formatted resource link returned by an MCP tool.", { name: "resource name, if provided", uri: MCP_URI, type: MCP_TYPE }),
];

export const TOOL_COMMON_TEXTS: readonly TextSpec[] = [
  must("tool_dry_run", t__tools__common__dry_run, "Error returned when a mutating tool is called during a dry run.", { tool: "tool name (and action, if applicable)" }),
];

export const ARG_COMMON_TEXTS: readonly TextSpec[] = [
];

export const FILE_TEXTS: readonly TextSpec[] = [
  must("file_path_form", t__tools__workspace__files__path_form, "Error returned by read when file_path is empty or contains a NUL byte."),
  must("file_no_workspace", t__tools__workspace__files__no_workspace, "Error returned by a workspace tool when no workspace is configured."),
  must("file_not_regular", t__tools__workspace__files__not_regular, "Error returned by read for non-regular files (such as devices or sockets).", { path: "file path" }),
  must("file_too_big", t__tools__workspace__files__too_big, "Error returned by read when an image or Markdown file exceeds the input size limit.", { path: "file path", kind: "label from file_kind_image or file_kind_markdown", limit: "maximum allowed bytes" }),
  must("file_changed", t__tools__workspace__files__changed, "Error returned by read when an image or Markdown file changes during reading.", { path: "file path", kind: "label from file_kind_image or file_kind_markdown" }),
  must("file_kind_image", t__tools__workspace__files__kind_image, "Kind label for images in file_too_big and file_changed."),
  must("file_kind_markdown", t__tools__workspace__files__kind_markdown, "Kind label for Markdown files in file_too_big and file_changed."),
];

export const PICTURE_SEND_TEXTS: readonly TextSpec[] = [
  must("picture_send_unreadable", t__messages__sending__unreadable, "Failure reason when an embedded image in a character reply cannot be read."),
  must("picture_send_too_big", t__messages__sending__too_big, "Failure reason when an embedded image or video exceeds the size limit.", { bytes: "actual size in bytes", limit: "maximum allowed bytes", video: "set for videos" }),
  must("picture_send_type", t__messages__sending__type, "Failure reason when an embedded file is not a supported image or video format."),
  must("picture_send_unsearched", t__messages__sending__unsearched, "Failure reason when workspace search fails while resolving embedded media.", { error: "error message" }),
  must("picture_send_failed", t__messages__sending__failed, "Failure reason when a resolved embed cannot be stored or sent.", { error: "error message" }),
  must("picture_send_problem", t__messages__sending__problem, "Line format for each failed embed in pictures_not_sent and start_refused.", { picture: "embed reference from the message", problem: "failure reason" }),
];

export const TOOL_RESULT_TEXTS: readonly TextSpec[] = [
  must("tool_invalid_args", t__tools__results__invalid_args, "Prefix for invalid-argument tool errors.", { error: "validation error detail" }),
  must("tool_io", t__tools__results__io, "Prefix for I/O tool errors.", { error: "I/O error detail" }),
  must("tool_not_implemented", t__tools__results__not_implemented, "Error returned for an unimplemented tool.", { tool: "tool name" }),
  must("tool_timed_out", t__tools__results__timed_out, "Error returned when a tool call exceeds its timeout and is terminated.", { seconds: "timeout in seconds", stopped: "set when partial output was captured", output: "captured output (stderr preceded by tool_stderr)" }),
  must("tool_timed_out_unconfirmed", t__tools__results__timed_out_unconfirmed, "Error returned when a tool call times out and cancellation was not acknowledged.", { seconds: "timeout in seconds" }),
  text("tool_stderr", t__tools__results__stderr, "Header before stderr output in bash results and tool_timed_out.", { stderr: "stderr text" }),
  must("tool_rejected", t__tools__results__rejected, "Error returned when Shore rejects a tool call before execution.", { tool: "tool name", reason: "rejection reason from tool_arg_* or tool_not_offered" }),
  must("tool_budget_spent", tools__results__tool_budget_spent, "Message sent on claude_agent and agy when a turn reaches its max_tool_rounds limit."),
  must("bash_background", t__tools__results__background, "Refusal message when run_in_background is requested on claude_agent's Bash tool.", {}),
  must("read_unreadable", t__tools__results__unreadable, "Refusal message when a harness file reader requests a file the character's tool user cannot read.", { path: "requested file path" }),
  must("tool_not_offered", t__tools__results__not_offered, "Rejection reason when the model calls a disabled tool."),
  must("purged_output", t__tools__results__purged, "Replaces a tool result that showed a message which was later purged."),
  text("tool_media_unsaved", t__tools__results__media_unsaved, "Note when Shore could not cache a separate copy of a tool-result image.", { label: "media label (path or type and size)" }),
  text("tool_media_attached", t__tools__results__media_attached, "Note appended after an attached tool-result image.", { label: "media label (path or type and size)", file: "cached file path, if the image had no workspace path" }),
  text("tool_media_failed", t__tools__results__media_failed, "Note appended when a tool-result image fails preparation.", { label: "media label (path or type and size)", error: "error message" }),
  text("tool_media_skipped", t__tools__results__media_skipped, "Note appended for tool-result images skipped due to policy or per-result limits.", { labels: "formatted list from tool_list_and_more", off: "set when inline images are disabled for the tool", images: "maximum images per tool result", bytes: "maximum prepared bytes per tool result" }),
  text("tool_media_left_out", t__tools__results__media_left_out, "Placeholder for media omitted from an error tool result.", { label: "media label (path or type and size)" }),
  text("tool_media_full", t__tools__results__media_full, "Note for an image read with original: true at full model-supported resolution.", { label: "media label", original: "original dimensions and format (e.g. 4000×3000 PNG)", sent: "sent dimensions, format, and token cost", first_frame: "set for animated images" }),
  text("tool_media_reduced", t__tools__results__media_reduced, "Note for a resized image read when images.read.tell_model is enabled.", { label: "media label", original: "original dimensions, format, and token cost", sent: "sent dimensions, format, and token cost", first_frame: "set for animated images", offer: "set when images.read.allow_original is true", path: "workspace file path, if different from label" }),
  text("tool_media_preview", t__tools__results__media_preview, "Note on agy separating an inline preview image from the full image saved to disk.", { label: "media label", preview: "preview dimensions and format", full: "full image dimensions and format" }),
  text("tool_media_tokens", t__tools__results__media_tokens, "Token count fragment used in tool_media_full and tool_media_reduced.", { count: "formatted token count", one: "set when count is 1" }),
  text("tool_list_and_more", t__tools__results__list_and_more, "Overflow list format used in tool_media_skipped and Markdown image notes.", { list: "comma-separated first items", count: "number of remaining items" }),
];

export const TOOL_OUTPUT_TEXTS: readonly TextSpec[] = [
  text("output_bash", t__tools__results__output__bash, "Formatted output of the bash tool.", { code: "exit code (unset if killed by signal)", workdir: "working directory", printed: "set when stdout is non-empty", stdout: "stdout text", stderr: "formatted stderr block, if non-empty", reload: "prompt_reload notice, if prompt files were edited" }),
];

export const MCP_ERROR_TEXTS: readonly TextSpec[] = [
  must("mcp_tool_error", t__mcp__errors__tool_error, "Error returned when an MCP server reports a tool execution error.", { tool: "tool name", error: "server error message" }),
  must("mcp_request_failed", t__mcp__errors__request_failed, "Error returned when transport/RPC communication with an MCP server fails.", { server: "server name", error: "error message" }),
  must("mcp_bad_arguments", t__mcp__errors__bad_arguments, "Error returned when an MCP tool receives non-object arguments.", { tool: "tool name", args: "JSON-serialized arguments received" }),
  must("mcp_cancelled", t__mcp__errors__cancelled, "Error returned when an MCP tool call is cancelled.", { tool: "tool name", server: "server name" }),
  must("mcp_unavailable", t__mcp__errors__unavailable, "Error returned when the target MCP server is disconnected.", { server: "server name" }),
];

export const TOOL_ARG_TEXTS: readonly TextSpec[] = [
  must("tool_arg_json", t__tools__arguments__schema__json, "Rejection detail in tool_rejected when tool arguments are invalid JSON.", { why: "JSON parse error", chars: "character count received" }),
  must("tool_arg_not_object", t__tools__arguments__schema__not_object, "Rejection detail in tool_rejected when tool arguments are not a JSON object.", { given: "actual JSON type (e.g. array, null)" }),
  must("tool_arg_missing", t__tools__arguments__schema__missing, "Rejection detail in tool_rejected for each missing required argument.", { argument: "argument name in backticks" }),
  must("tool_arg_extra", t__tools__arguments__schema__extra, "Rejection detail in tool_rejected for each unexpected argument.", { argument: "argument name in backticks" }),
  must("tool_arg_type", t__tools__arguments__schema__type, "Rejection detail in tool_rejected for an argument with the wrong type.", { argument: "argument name in backticks", an: "set when type starts with a vowel", type: "expected type name" }),
  must("tool_arg_enum", t__tools__arguments__schema__enum, "Rejection detail in tool_rejected for an argument outside its allowed enum values.", { argument: "argument name in backticks", allowed: "comma-separated allowed values" }),
  must("tool_arg_format", t__tools__arguments__schema__format, "Rejection detail in tool_rejected for an argument failing a JSON Schema format check.", { argument: "argument name in backticks", format: "expected format name in quotes" }),
  must("tool_arg_other", t__tools__arguments__schema__other, "Fallback rejection detail in tool_rejected for other JSON Schema violations.", { argument: "argument name in backticks", problem: "validator error message", keyword: "violated JSON Schema keyword" }),
];

export const PIN_TEXTS: readonly TextSpec[] = [
  text("pin_output_cut", t__engine__pins__output_cut, "Truncation notice when a pinned command's output exceeds the per-file size limit.", { limit: "per-file size limit (e.g. 32 KB)", total: "actual output size" }),
  text("pin_killed", t__engine__pins__killed, "Note appended when a pinned command was killed by a signal."),
  text("pin_exit_status", t__engine__pins__exit_status, "Note appended when a pinned command exited non-zero.", { code: "exit status code" }),
  text("pin_timed_out", t__engine__pins__timed_out, "Placeholder when a pinned command exceeded its timeout.", { limit: `timeout duration (${EXACT})` }),
  text("pin_not_run", t__engine__pins__not_run, "Placeholder when a pinned command could not be started.", { error: "error message" }),
  text("pin_silent", t__engine__pins__silent, "Placeholder when a pinned command produced no output."),
  text("pin_file_unshown", t__engine__pins__file_unshown, "Placeholder when a pinned project file is not valid text.", { path: "file path", reason: "reason from pin_is_picture or pin_not_utf8" }),
  text("pin_file_cut", t__engine__pins__file_cut, "Truncation notice when a pinned project file exceeds the per-file size limit.", { limit: "per-file size limit (e.g. 32 KB)", total: "actual file size", path: "file path" }),
  must("pin_is_picture", t__engine__pins__is_picture, "Reason used in pin_file_unshown and pin_not_text for image files."),
  must("pin_not_utf8", t__engine__pins__not_utf8, "Reason used in pin_file_unshown and pin_not_text for non-UTF-8 files."),
  must("pin_no_index", t__engine__pins__no_index, "Error when pinning a directory wikilink that has no INDEX.md.", { link: "wikilink", folder: "directory path", index: "expected index filename (INDEX.md)" }),
  must("pin_not_file", t__engine__pins__not_file, "Error when pinning a path that is not a regular file.", { file: "given path", folder: "set when the path is a directory" }),
  must("pin_missing", t__engine__pins__missing, "Error when pinning a missing file.", { file: "given path", link: "suggested wikilink match, if found", why: "name-lookup error detail, if no match found" }),
  must("pin_too_big", t__engine__pins__too_big, "Error when pinning a file that exceeds the per-file size limit.", { file: "file path", size: "file size", limit: "per-file size limit" }),
  must("pin_not_text", t__engine__pins__not_text, "Error when pinning a non-text file.", { file: "file path", reason: "reason from pin_is_picture or pin_not_utf8" }),
  must("pin_too_many", t__engine__pins__too_many, "Error when pinned project files exceed the combined size limit.", { total: "combined size", limit: "combined size limit" }),
];

export const MISC_TOOL_TEXTS: readonly TextSpec[] = [
  must("bash_command_form", t__tools__answers__bash_command_form, "Error when bash receives an empty command or NUL byte."),
  must("bash_workdir_form", t__tools__answers__bash_workdir_form, "Error when bash receives a workdir containing a NUL byte."),
  must("bash_not_run", t__tools__answers__bash_not_run, "Error when the bash process cannot be spawned.", { workdir: "working directory", error: "error message" }),
  must("workspace_not_made", t__tools__answers__workspace_not_made, "Error when Shore cannot create the character workspace directory.", { dir: "workspace path", user: "configured tools.user, if any", error: "error message" }),
  must("check_timed_out", t__tools__answers__check_timed_out, "Failure message recorded when a reminder check command times out."),
  must("check_not_run", t__tools__answers__check_not_run, "Failure message recorded when a reminder check command cannot be started.", { error: "error message" }),
  must("check_failed", t__tools__answers__check_failed, "Failure message recorded when a reminder check command exits non-zero.", { code: "exit status code", said: "stderr excerpt (max 500 chars), if any" }),
  text("check_cut", t__tools__answers__check_cut, "Truncation suffix for oversized reminder check output, stderr, or wake failure messages.", { text: "retained prefix" }),
];

export const NAME_TEXTS: readonly TextSpec[] = [
  must("names_many", t__tools__workspace__names__many, "Error when a wikilink matches multiple files or directories.", { count: "total match count", folders: "set when matching directories", shown: "comma-separated disambiguated links", more: "remaining match count, if truncated" }),
  must("names_none", t__tools__workspace__names__none, "Error when a wikilink matches nothing.", { file: "set when searching files", folder: "set when searching directories", close: "comma-separated similar link suggestions, if any" }),
  must("names_not_shown", t__tools__workspace__names__not_shown, "Error when an embedded media wikilink resolves to a non-media file or directory.", { folder: "set when target is a directory", path: "resolved path", kind: "expected type from names_picture or names_picture_or_video", suggestion: "matching media link with the same stem, if any" }),
  must("names_picture", t__tools__workspace__names__picture, "Expected type label in names_not_shown for Markdown image embeds."),
  must("names_picture_or_video", t__tools__workspace__names__picture_or_video, "Expected type label in names_not_shown for message media embeds."),
  must("names_no_file", t__tools__workspace__names__no_file, "Error when a wikilink target is empty (e.g. [[]])."),
  must("names_tried_as", t__tools__workspace__names__tried_as, "Detail appended to read_missing after fallback wikilink lookup fails.", { link: "wikilink tried", error: "lookup error" }),
  must("names_link_failed", t__tools__workspace__names__link_failed, "Error returned by read when a wikilink fails to resolve.", { link: "wikilink", error: "lookup error" }),
];

export const THREAD_REFUSAL_TEXTS: readonly TextSpec[] = [
  must("threads_exists", t__tools__threads__threads__answers__exists, "Error when creating a thread with an ID that already exists.", { thread: "quoted thread ID", character: "character name" }),
  must("threads_not_found", t__tools__threads__threads__answers__not_found, "Error when referencing a missing or archived thread.", { thread: "quoted thread ID", character: "character name" }),
  must("projects_file_command_empty", t__tools__self__file_command_empty, "Error when a project file entry is just '!'.", {}),
  must("projects_file_command_lines", t__tools__self__file_command_lines, "Error when a pinned project command spans multiple lines.", { pin: "quoted command entry" }),
  must("projects_file_path_empty", t__tools__self__file_path_empty, "Error when a pinned project file path is empty."),
  must("projects_file_leaves", t__tools__self__file_leaves, "Error when a pinned project file path traverses outside the workspace.", { pin: "quoted file path" }),
  must("projects_file_bang", t__tools__self__file_bang, "Error when a workspace file path starts with '!' (reserved for commands).", { path: "file path" }),
  must("projects_files_too_many", t__tools__self__files_too_many, "Error when a project exceeds the maximum number of pinned files.", { count: "maximum files per project" }),
  must("projects_files_no_bash", t__tools__self__files_no_bash, "Error when a character without bash attempts to add pinned commands to a project.", { pins: "comma-separated command entries" }),
  must("projects_file_in_prompt", t__tools__self__file_in_prompt, "Reason in projects_files_unloadable when a file is already in the system prompt list.", { path: "file path" }),
  must("projects_files_unloadable", t__tools__self__files_unloadable, "Error when one or more pinned project files cannot be loaded.", { one: "set when only one file failed", problems: "newline-separated problem list" }),
];

const TOOL_TEXTS_SHIPPED: Readonly<Record<string, { description: string; parameters: Readonly<Record<string, string>> }>> = {
  read: { description: tools__workspace__read__read, parameters: { file_path: tools__workspace__read__file_path, offset: tools__workspace__read__offset, limit: tools__workspace__read__limit, original: tools__workspace__read__original } },
  bash: { description: tools__bash__bash, parameters: { command: tools__bash__command, workdir: tools__bash__workdir } },
};

const TOOL_VALUES = { user: "user display name", char: "character name", character_name: "character name", "<tool>": "enabled tool name placeholder (e.g. {{read}})" };

export function toolText(tool: string): string {
  return `tool_${tool}`;
}

export function parameterText(tool: string, parameter: string): string {
  return `tool_${tool}_${parameter}`;
}

export const TOOL_TEXTS: readonly TextSpec[] = Object.entries(TOOL_TEXTS_SHIPPED).flatMap(([tool, { description, parameters }]) => [
  text(toolText(tool), description, `The description of the ${tool} tool.`, TOOL_VALUES),
  ...Object.entries(parameters).map(([parameter, shipped]) => text(parameterText(tool, parameter), shipped, `The description of the ${parameter} parameter of ${tool}.`, TOOL_VALUES)),
]);

export const SELF_TEXTS: readonly TextSpec[] = [
  text("self_thread_started", t__tools__self__thread_started, "Confirmation printed by shore self thread new.", { thread: "new thread ID", label: "thread label or ID", project: "project name, if set", user: "user display name" }),
  must("self_thread_no_text", t__tools__self__thread_no_text, "Error when shore self thread new is called with no message text."),
  text("self_reminder_set", t__tools__self__reminder_set, "Confirmation printed by shore self reminder add.", { id: "reminder ID", when: `first due time: ${WHEN}`, every: "recurrence interval, if set", project: "project name, if set", check: "check command, if set" }),
  text("self_reminder_line", t__tools__self__reminder_line, "Single reminder entry printed by shore self reminder list.", { id: "reminder ID", when: `next due time: ${WHEN}`, every: "recurrence interval, if set", project: "project name, if set", check: "check command, if set", note: "reminder note", failed: "last check failure message, if any", failed_at: `time of last check failure: ${WHEN}`, wake_failed: "last wake failure message, if a retry is pending", wake_failed_at: `time of last wake failure: ${WHEN}` }),
  text("self_reminder_none", t__tools__self__reminder_none, "Output of shore self reminder list when no reminders are set."),
  text("self_reminder_cancelled", t__tools__self__reminder_cancelled, "Confirmation printed by shore self reminder cancel.", { id: "reminder ID", note: "cancelled reminder note" }),
  must("self_reminder_id_form", t__tools__self__reminder_id_form, "Error when shore self reminder edit or cancel receives a non-numeric ID."),
  text("self_reminder_changed", t__tools__self__reminder_changed, "Confirmation printed by shore self reminder edit.", { id: "reminder ID", when: `next due time: ${WHEN}`, every: "recurrence interval, if set", project: "project name, if set", check: "check command, if set" }),
  text("self_reminder_unchanged", t__tools__self__reminder_unchanged, "Output of shore self reminder edit when nothing differs from the reminder as it was.", { id: "reminder ID" }),
  must("self_reminder_edit_nothing", t__tools__self__reminder_edit_nothing, "Error when shore self reminder edit is given nothing to change."),
  must("self_reminder_no_when", t__tools__self__reminder_no_when, "Error when shore self reminder add is called without a time."),
  must("reminders_when_form", t__tools__self__when_form, "Error when a reminder time string cannot be parsed.", { when: "input string" }),
  must("reminders_when_past", t__tools__self__when_past, "Error when a reminder time is in the past.", { when: "input string" }),
  must("reminders_every_form", t__tools__self__every_form, "Error when a reminder --every interval cannot be parsed.", { every: "input string" }),
  must("reminders_note_empty", t__tools__self__note_empty, "Error when a reminder note is empty."),
  must("reminders_note_long", t__tools__self__note_long, "Error when a reminder note exceeds the character limit.", { max: "maximum characters" }),
  must("reminders_not_found", t__tools__self__reminder_not_found, "Error when changing or cancelling a reminder ID that does not exist.", { id: "requested reminder ID" }),
  text("self_project_made", t__tools__self__project_made, "Confirmation printed by shore self project new.", { name: "project name", project: "project ID", folder: "folder name, if set", files: "comma-separated pinned files, if any" }),
  text("self_project_changed", t__tools__self__project_changed, "Confirmation printed by shore self project edit.", { name: "project name", changes: "semicolon-separated summary from self_change_* templates" }),
  text("self_change_name", t__tools__self__change_name, "Change fragment in self_project_changed when the project is renamed.", { name: "new name" }),
  text("self_change_instructions", t__tools__self__change_instructions, "Change fragment in self_project_changed when project instructions change.", { set: "set when instructions were newly added", cleared: "set when instructions were cleared" }),
  text("self_change_files", t__tools__self__change_files, "Change fragment in self_project_changed when pinned files change.", { files: "comma-separated pinned files, if any" }),
  text("self_change_folder", t__tools__self__change_folder, "Change fragment in self_project_changed when the project folder changes.", { folder: "folder name, if set" }),
  text("self_project_unchanged", t__tools__self__project_unchanged, "Output of shore self project edit when no fields changed.", { name: "project name" }),
  text("self_project_line", t__tools__self__project_line, "Single project entry printed by shore self project list.", { name: "project name", project: "project ID", folder: "folder name, if set", archived: "set if archived", count: "thread count", one: "set when count is 1", instructions: "project instructions, if set", files: "comma-separated pinned files, if any" }),
  text("self_project_none", t__tools__self__project_none, "Output of shore self project list when no projects exist."),
  must("self_project_no_name", t__tools__self__project_no_name, "Error when shore self project edit is called without a project name or ID."),
  must("projects_name_empty", t__tools__self__name_empty, "Error when a project name is empty."),
  must("projects_name_long", t__tools__self__name_long, "Error when a project name exceeds the character limit.", { max: "maximum characters" }),
  must("projects_name_control", t__tools__self__name_control, "Error when a project name contains control characters."),
  must("projects_folder_long", t__tools__self__folder_long, "Error when a folder name exceeds the character limit.", { max: "maximum characters" }),
  must("projects_folder_control", t__tools__self__folder_control, "Error when a folder name contains control characters."),
  must("projects_folder_not_found", t__tools__self__folder_not_found, "Error when referencing a folder that contains no projects.", { folder: "quoted folder name" }),
  must("projects_not_found", t__tools__self__project_not_found, "Error when referencing a project that does not exist.", { project: "quoted project name or ID" }),
  must("projects_exists", t__tools__self__project_exists, "Error when creating or renaming a project to an existing name.", { project: "quoted project name" }),
  must("projects_archived", t__tools__self__project_archived, "Error when editing or using an archived project.", { project: "quoted project name", user: "user display name" }),
  must("self_unavailable", t__tools__self__unavailable, "Error when a shore self command runs outside an active turn."),
];

export const AGY_TEXTS: readonly TextSpec[] = [
  must("agy_earlier_messages_open", agy__earlier_messages_open, "Header before replayed conversation history when opening a new agy session."),
  must("agy_earlier_messages_close", agy__earlier_messages_close, "Footer after replayed conversation history when opening a new agy session."),
  must("agy_added_messages_open", agy__added_messages_open, "Header before messages added since the last reply on a resumed agy session."),
  must("agy_added_messages_close", agy__added_messages_close, "Footer after messages added since the last reply on a resumed agy session."),
  must("agy_earlier_pictures", agy__earlier_pictures, "Header before numbered images referenced in replayed agy history."),
  must("agy_goes_on", agy__goes_on, "Prompt sent to agy when continuing a conversation with no trailing user turn."),
  text("agy_command_note", agy__command_note, "System prompt note on agy explaining the shell pre-tool hook notice and command timeout.", { tool: "agy shell tool name", limit: "timeout in seconds, if configured" }),
  text("agy_read_note", agy__read_note, "System prompt note on agy explaining absolute path requirements and per-turn media cap.", { tool: "agy file reader tool name", limit: "per-turn media byte cap (e.g. 10 MB)" }),
  must("agy_media_refusal", agy__media_refusal, "Error when an agy file read exceeds the per-turn media byte cap.", { size: "file size (e.g. 12 MB)", opened: "media already opened this turn, if non-zero", limit: "per-turn media byte cap" }),
  must("agy_call_abandoned", agy__call_abandoned, "Tool result placeholder when agy exits before a running tool call finishes."),
  must("agy_call_refused", agy__call_refused, "Permission refusal message when agy calls a disallowed tool."),
  must("agy_reads_only_own", agy__reads_only_own, "Permission refusal message when agy calls its file reader outside tool-result files.", { tool: "agy file reader tool name" }),
  must("agy_tool_guide", agy__tool_guide, "System prompt section on agy documenting Shore-served MCP tools.", { mcp_tool: "agy MCP call tool name", server: "Shore MCP server name", tools: "rendered tool definitions and JSON schemas" }),
  must("agy_tool_list_short", agy__tool_list_short, "Short list_tools response on agy when the full tool guide exceeds the result size ceiling.", { names: "comma-separated tool names" }),
  must("agy_no_turn", agy__no_turn, "Error returned by Shore's agy MCP endpoint when no turn is active."),
  must("agy_no_result", agy__no_result, "Error returned by Shore's agy MCP endpoint when no tool result is available."),
  must("agy_unknown_tool", agy__unknown_tool, "Error returned by Shore's agy MCP endpoint for an unknown tool name.", { tool: "requested tool name", names: "comma-separated available tool names" }),
];

export const TEXTS: readonly TextSpec[] = [...SELF_TEXTS, ...MESSAGE_TEXTS, ...VALUE_TEXTS, ...SYSTEM_TEXTS, ...TOOL_TEXTS, ...OTHER_TEXTS, ...IMAGE_TEXTS, ...MEDIA_TEXTS, ...READ_TEXTS, ...MCP_TEXTS, ...TOOL_COMMON_TEXTS, ...ARG_COMMON_TEXTS, ...FILE_TEXTS, ...PICTURE_SEND_TEXTS, ...TOOL_RESULT_TEXTS, ...TOOL_OUTPUT_TEXTS, ...MCP_ERROR_TEXTS, ...TOOL_ARG_TEXTS, ...PIN_TEXTS, ...MISC_TOOL_TEXTS, ...NAME_TEXTS, ...THREAD_REFUSAL_TEXTS, ...AGY_TEXTS];

export const TEXT_SPECS: ReadonlyMap<string, TextSpec> = new Map(TEXTS.map((spec) => [spec.name, spec]));

export function shippedText(name: string): string {
  const spec = TEXT_SPECS.get(name);
  if (spec === undefined) throw new Error(`Shore has no text named "${name}"`);
  return spec.shipped;
}
