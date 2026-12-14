import engine__idle_resume from "../../prompts/engine/idle_resume.md" with { type: "text" };
import engine__pin_cut from "../../prompts/engine/pin_cut.md" with { type: "text" };
import engine__pin_left_out from "../../prompts/engine/pin_left_out.md" with { type: "text" };
import engine__pinned_command from "../../prompts/engine/pinned_command.md" with { type: "text" };
import engine__pinned_file from "../../prompts/engine/pinned_file.md" with { type: "text" };
import engine__regenerate from "../../prompts/engine/regenerate.md" with { type: "text" };
import engine__overview from "../../prompts/engine/overview.md" with { type: "text" };
import engine__overview_thread from "../../prompts/engine/overview_thread.md" with { type: "text" };
import engine__overview_project from "../../prompts/engine/overview_project.md" with { type: "text" };
import engine__overview_alarm from "../../prompts/engine/overview_alarm.md" with { type: "text" };
import engine__overview_more from "../../prompts/engine/overview_more.md" with { type: "text" };
import engine__thread_title from "../../prompts/engine/thread_title.md" with { type: "text" };
import engine__text_before_tools from "../../prompts/engine/text_before_tools.md" with { type: "text" };
import engine__project from "../../prompts/engine/project.md" with { type: "text" };
import engine__alarm_wake from "../../prompts/engine/alarm_wake.md" with { type: "text" };
import engine__alarm_wake_again from "../../prompts/engine/alarm_wake_again.md" with { type: "text" };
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
import t__messages__sending__too_many from "../../prompts/messages/sending/too_many.md" with { type: "text" };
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
import messages__time_later from "../../prompts/messages/time_later.md" with { type: "text" };
import messages__time from "../../prompts/messages/time.md" with { type: "text" };
import messages__wake_turn from "../../prompts/messages/wake_turn.md" with { type: "text" };
import tools__bash__bash from "../../prompts/tools/bash/bash.md" with { type: "text" };
import tools__bash__shell from "../../prompts/tools/bash/shell.md" with { type: "text" };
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
import t__tools__self__alarm_set from "../../prompts/tools/self/alarm_set.md" with { type: "text" };
import t__tools__self__alarm_line from "../../prompts/tools/self/alarm_line.md" with { type: "text" };
import t__tools__self__alarm_none from "../../prompts/tools/self/alarm_none.md" with { type: "text" };
import t__tools__self__alarm_cancelled from "../../prompts/tools/self/alarm_cancelled.md" with { type: "text" };
import t__tools__self__alarm_id_form from "../../prompts/tools/self/alarm_id_form.md" with { type: "text" };
import t__tools__self__alarm_no_when from "../../prompts/tools/self/alarm_no_when.md" with { type: "text" };
import t__tools__self__when_form from "../../prompts/tools/self/when_form.md" with { type: "text" };
import t__tools__self__when_past from "../../prompts/tools/self/when_past.md" with { type: "text" };
import t__tools__self__every_form from "../../prompts/tools/self/every_form.md" with { type: "text" };
import t__tools__self__note_empty from "../../prompts/tools/self/note_empty.md" with { type: "text" };
import t__tools__self__note_long from "../../prompts/tools/self/note_long.md" with { type: "text" };
import t__tools__self__alarm_not_found from "../../prompts/tools/self/alarm_not_found.md" with { type: "text" };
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

const WHEN = "the time, like Friday 2026-10-30 · 12:00 PM, with the day named as weekday has it";
const LENGTH = "a length of time, as length has it, like 5 minutes, about an hour or 3 days";
const EXACT = "as exact_length has it";

export const MESSAGE_TEXTS: readonly TextSpec[] = [
  text("picture", messages__picture, "Before a picture the user attached, naming its file, and in place of the picture in chat_logs.", { path: "the picture's file, or in chat_logs its name once the file is gone" }),
  text("embed_sent", messages__embed_sent, "In chat_logs, in place of a picture or video the character put in a message and sent.", { name: "its file's name", video: "set when it is a video" }),
  text("embed_not_sent", messages__embed_not_sent, "The same, for one that could not be sent.", { name: "the name it was given in the message", video: "set when the name is a video's" }),
  must("attachment", messages__attachment, "Before a message, for each file the user attached that is not a picture: the file is not sent, only where it is kept. In chat_logs too, without the path once the file is gone.", { name: "the file's name as the user sent it", path: "where Shore keeps it, unset in chat_logs once the file is gone" }),
  must("attachment_gone", messages__attachment_gone, "In place of attachment once Shore no longer keeps the file.", { name: "the file's name as the user sent it" }),
  must("picture_gone", messages__picture_gone, "In place of a picture whose file is gone: one the user attached, or one a tool returned that Shore no longer keeps.", { name: "the picture's file name" }),
  text("time", messages__time, "At the start of a user's message: the time, when chat.user_timestamps says one is due.", { now: WHEN }),
  text("time_later", messages__time_later, "In place of time after a gap of half an hour or more.", {
    gap: "how long it has been, as length has it, like about an hour, 3 hours or about a day",
    now: WHEN,
    last_thread: "the other thread the user was last in, when it was another one",
    last_length: `how long ago they were last there: ${LENGTH}`,
  }),
  text("pictures_not_sent", messages__pictures_not_sent, "At the start of the user's message after one of the character's whose pictures could not be sent.", { pictures: "a line for each picture: - its name: why" }),
  must("earlier_not_shown", messages__earlier_not_shown, "A user turn put first when the conversation would otherwise open with the character's turn, earlier turns were left out and there is no handover from them. After a handover, when turns were left out since it."),
  must("handed_over", messages__handed_over, "The start of a compacted thread's conversation: at the start of the user's first message, or a user turn of its own when the character's turn comes first.", { handover: "the thread's handover, as it was written or as the user has edited it" }),
  must("opened_by_you", messages__opened_by_you, "The same, when the character opened the conversation."),
  must("wake_turn", messages__wake_turn, "A user turn put before a message the character sent from a wake.", { at: `when it was sent, unless chat.user_timestamps is never: ${WHEN}` }),
  text("reply_failed", messages__reply_failed, "At the end of a reply of the character's that failed partway through, kept with what it had written by then."),
  must("reply_failed_tool", messages__reply_failed_tool, "The result of a tool call the character made in a reply that failed before the tool returned."),
  must("sent_picture", messages__sent_picture, "In place of a picture the character sent, where the picture itself is not sent back.", { caption: "its caption, when it has one" }),
  text("regenerate", engine__regenerate, "After the last message, while a reply is written again.", {
    user: "the user's name",
    take: "set when the user asked for another take",
    reason: "why the user asked for it again, when they said",
    attempts: "the earlier attempts",
  }),
];

const DAY = (name: string): string => `set on a ${name}`;

export const VALUE_TEXTS: readonly TextSpec[] = [
  text("length", values__length, "How long it has been, rounded: in status_item, status_cleared, time_later, the last_wrote_ texts and threads_entry. One of its values is set.", {
    a_minute: "set when it rounds to a minute or less",
    minutes: "how many minutes it rounds to, when that is more than one and it is under an hour",
    about_an_hour: "set from an hour to an hour and a half, and in time_later's gap from half an hour",
    hours: "how many hours it rounds to, from an hour and a half to 18 hours",
    about_a_day: "set from 18 to 36 hours",
    days: "how many days it rounds to, from 36 hours on",
  }),
  text("exact_length", values__exact_length, "A length of time Shore's settings give: the time limit of a command in a project's files. One of seconds, minutes and hours is set.", {
    seconds: "how many seconds, when it is under a minute",
    minutes: "how many whole minutes, when it is a minute or more and not a whole number of hours",
    hours: "how many hours, when it is a whole number of them",
    one: "set when that number is 1",
  }),
  text("weekday", values__weekday, "The day's name at the start of every time Shore writes for the model, like the time line's. One of its values is set.", {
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
  text("overview", engine__overview, "The system prompt's overview part: where the character is, and its threads, projects and alarms.", {
    user: "the user's name",
    thread: "this thread's id",
    label: "its label, when it has one",
    project: "the project it is in, when it is in one",
    written: `when the overview was written: ${WHEN}`,
    pinned: "the pinned threads, one overview_thread line each, when there are any",
    projects: "the projects, one overview_project line each, when there are any",
    threads: "the threads in no project, newest first, one overview_thread line each, when there are any",
    alarms: "the alarms, soonest first, one overview_alarm line each, when there are any",
  }),
  text("overview_thread", engine__overview_thread, "A thread in the overview.", { thread: "its id", label: "its label, when it has one", project: "its project, when it is in one", when: `when it was last active: ${WHEN}` }),
  text("overview_project", engine__overview_project, "A project in the overview.", { name: "its name", folder: "the folder it is in, when it is in one", count: "how many threads are in it", one: "set when that is one", newest: "its newest thread's label", when: `when that thread was last active: ${WHEN}` }),
  text("overview_alarm", engine__overview_alarm, "An alarm in the overview.", { id: "its number", when: `when it goes off next: ${WHEN}`, every: "how often it repeats, like 1d or 2h, when it does", project: "its project, when it has one", note: "its note, on one line and cut short", failed: "why its check failed last time, on one line and cut short, when it did", failed_at: `when that was: ${WHEN}`, wake_failed: "why waking the character failed last time, on one line and cut short, when it did and is to be tried again", wake_failed_at: `when that was: ${WHEN}` }),
  text("overview_more", engine__overview_more, "After the overview's threads or alarms, when there are more than it lists.", { count: "how many more" }),
  must("alarm_wake", engine__alarm_wake, "The message that opens the thread an alarm wakes the character in.", {
    id: "the alarm's number",
    now: `when it went off: ${WHEN}`,
    set: `when it was set: ${WHEN}`,
    from: "the thread it was set in, when it was set in one",
    every: "how often it repeats, like 1d or 2h, when it does",
    late: `the time now, when an earlier try at waking the character failed: ${WHEN}`,
    problem: "why that try failed",
    check: "its check, when it has one",
    failed: "why its check failed, when it did, which only wakes the character when the alarm goes off once",
    note: "its note",
    output: "what its check printed, when it has a check",
    project: "the project the thread is in, when the alarm has one",
    user: "the user's name",
  }),
  must("alarm_wake_again", engine__alarm_wake_again, "The message that wakes the character again in an alarm's thread, when the wake before was cut off after it had started.", {
    id: "the alarm's number",
    now: `the time now: ${WHEN}`,
    problem: "why the wake before was cut off, when that is known",
  }),
  text("project", engine__project, "The system prompt's project part, in a thread in a project.", { name: "the project's name", instructions: "its instructions, when it has any", files: "set when it has files" }),
  text("pinned_file", engine__pinned_file, "A project's file, in the project part.", { path: "the file's path", content: "what is in it, when anything is" }),
  text("pinned_command", engine__pinned_command, "A command in a project's files, in the project part.", { command: "the command", output: "what it printed, once it has run" }),
  text("pin_left_out", engine__pin_left_out, "In place of a project file that doesn't fit in what a project's files can take together.", { limit: "how much they can take, like 128 KB", path: "the file, when it is a file rather than a command" }),
  text("pin_cut", engine__pin_cut, "After the part of a project file that fits, when the rest doesn't.", { limit: "how much a project's files can take, like 128 KB", path: "the file, when it is a file rather than a command" }),
  text("text_before_tools", engine__text_before_tools, "At the end of the system prompt, for a character with tools on a Claude model that gives Shore only a summary of longer text written before a tool call: Fable 5 and later, Mythos 5.1 and later, and Opus and Sonnet 5.5 and later.", { user: "the user's name" }),
];

export const OTHER_TEXTS: readonly TextSpec[] = [
  text("result_cut", tools__results__result_cut, "In a tool's result that was too long, where it was cut.", {
    tail: "how many characters are shown after the note, when any are",
    left_out: "how many characters are left out",
    total: "how many the result had",
    lines: "how many whole lines are left out, like 1 line or 12 lines, when the cut falls between lines",
    head: "how many characters are shown before the note",
  }),
  text("prompt_reload", tools__results__prompt_reload, "After the result of a tool that changed a file in the prompt.", { files: "the files, with \", \" between them" }),
  must("start_refused", tools__results__start_refused, "shore self thread's result when pictures in the opening of a new thread can't be sent.", { pictures: "a line for each picture: - its name: why" }),
  must("handover", memory__compaction__handover, "The request for the handover that opens a thread once it is compacted, sent as a user turn at the end of the thread's own conversation. The handover is what the reply has between <handover> and </handover>, or the whole reply without them.", { char: "the character's name", user: "the user's name", keep: "how many of the latest turns stay, when any do", one: "set when that is one", focus: "what the user asked it to focus on, when they did", label: "set when the segment is to be given a label too, which is what the reply has between <label> and </label>" }),
  must("label", memory__compaction__label, "The request for a segment's label when no handover gave it one, after the segment's conversation written out as lines of who said what, each message cut at 1,000 bytes and the whole cut to 30,000 bytes from the middle.", { char: "the character's name", user: "the user's name", cut: "set when anything was cut" }),
  must("thread_title", engine__thread_title, "The request for a thread's title, after its conversation written out as lines of who said what, each message cut at 1,000 bytes and the whole at 3,000. A new thread is named from its start once the first reply in it is saved; a rename the user asks the model for is named from its latest part.", { char: "the character's name", user: "the user's name", cut: "set when a message or the conversation was cut", latest: "set when the user asked for a new title, so the latest part of the thread is shown" }),
  must("idle_resume", engine__idle_resume, "The user turn of a request rebuilt to keep the cache warm, when the conversation has none."),
  text("output_cut", tools__results__output_cut, "After what a bash command printed, on each of its output and its errors, when it printed more than 1 MB there."),
];

const OMITTED = "why, as one of the image_ reasons has it";

export const IMAGE_TEXTS: readonly TextSpec[] = [
  text("image_omitted", images__image_omitted, "In place of a picture that can't be sent to the model.", { image: "the picture's file name, or image_in_message or image_in_tool_result when it has none", reason: OMITTED }),
  text("image_in_message", images__in_message, "What image_omitted calls a picture in a message that has no file name."),
  text("image_in_tool_result", images__in_tool_result, "What image_omitted calls a picture in a tool's result that has no file name."),
  text("image_type", images__type, "image_omitted's reason when a picture's type is not one models take.", { type: "its type, when it has one" }),
  text("image_extension", images__extension, "image_omitted's reason when a picture's file name doesn't end in a type models take.", { extension: "the end of its file name, like .bmp, when it has one" }),
  text("image_no_data", images__no_data, "image_omitted's reason when a picture came with nothing in it."),
  text("image_too_big", images__too_big, "image_omitted's reason when a picture is too big to send.", { bytes: "how many bytes it is", limit: "how many it can be" }),
  text("image_changed", images__changed, "image_omitted's reason when a picture's file has changed since the model was shown it."),
  text("image_unreadable", images__unreadable, "image_omitted's reason when a picture's file can't be read.", { error: "why" }),
  text("image_not_uploaded", images__not_uploaded, "image_omitted's reason when the client named a picture it didn't send."),
  text("image_not_saved", images__not_saved, "image_omitted's reason when Shore couldn't keep a picture the user sent."),
  text("image_request_cap", images__request_cap, "image_omitted's reason when a request carries more pictures than it can, for each older one left out.", { images: "how many it can carry", chars: "how many base64 characters they can be together" }),
  text("image_text_only", images__text_only, "image_omitted's reason when the model doesn't take pictures.", { model: "the provider and model, like openrouter/some-model" }),
  text("image_from_tool", images__from_tool, "Before the pictures of a tool's result, on providers that take them in a message of their own: OpenAI's and the AI SDK's.", { tool: "the tool's name, when Shore knows it", id: "the tool call's id" }),
  text("image_from_tool_one", images__from_tool_one, "Before each picture of a tool's result on Gemini models before Gemini 3.", { tool: "the tool's name, or the call's id when Shore doesn't know it", id: "the tool call's id" }),
];

export const MEDIA_TEXTS: readonly TextSpec[] = [
  text("media_omitted", media__omitted, "In place of a sound or video that can't be sent to the model.", { type: "its type, like audio/mpeg", video: "set when it is a video", reason: "why, as media_not_taken or media_request_cap has it" }),
  text("media_not_taken", media__not_taken, "media_omitted's reason when the model doesn't take sound or video of its type.", { model: "the provider and model, like openrouter/some-model" }),
  text("media_request_cap", media__request_cap, "media_omitted's reason for an older sound or video left out so that those sent stay within what a request can carry.", { chars: "how many base64 characters they can be together" }),
  text("media_from_tool", media__from_tool, "Before each sound or video of a tool's result, on providers that take it in a part or message of its own: Gemini's, OpenAI's and the AI SDK's.", { video: "set when it is a video", tool: "the tool's name, or the call's id when Shore doesn't know it", id: "the tool call's id" }),
  must("media_gone", media__gone, "In place of a sound or video a tool returned that Shore no longer keeps.", { video: "set when it is a video", name: "its file name in Shore's cache" }),
];

const READ_PATH = "the file's path";
const READ_LIST = "the images' names, with \", \" between them and how many more after the first few";

export const READ_TEXTS: readonly TextSpec[] = [
  text("read_lines", read__lines, "The first line of what read answers for a text file.", { path: READ_PATH, from: "the first line shown", to: "the last line shown" }),
  text("read_more", read__more, "The last line of what read answers when the file goes on past what it shows.", { offset: "the line to go on from", limit: "the limit it was given" }),
  text("read_end", read__end, "The last line of what read answers when it shows the end of the file."),
  must("read_empty", read__empty, "What read answers for an empty file.", { path: READ_PATH }),
  must("read_past_end", read__past_end, "What read answers when the offset it was given is past the file's last line.", { path: READ_PATH, offset: "the offset" }),
  text("read_line_cut", read__line_cut, "After a line read cuts short because it is too long.", { chars: "how many characters of it are shown" }),
  must("read_binary", read__binary, "read's error for a file that isn't text.", { path: READ_PATH }),
  must("read_not_utf8", read__not_utf8, "read's error for a file that isn't UTF-8 text.", { path: READ_PATH }),
  text("read_found", read__found, "Before what read answers when the file it was given doesn't exist and it found one of that name.", { asked: "what it was given", link: "the file it found, as a link" }),
  text("read_found_folder", read__found_folder, "The same, when it was given a folder and found a file of that name.", { asked: "what it was given", link: "the file it found, as a link" }),
  must("read_missing", read__missing, "read's error for a file that doesn't exist and has no other file of its name.", { path: READ_PATH, why: "what the search by name found" }),
  must("read_folder_options", read__folder_options, "read's error when it is given offset, limit or original for a folder."),
  must("read_image_data", read__image_data, "read's error for a file named as a picture that isn't one it can read.", { path: READ_PATH }),
  must("read_text_options", read__text_options, "read's error when it is given offset or limit for a picture."),
  must("read_original_off", read__original_off, "read's error when it is given original while images.read.allow_original is off."),
  must("read_original_image", read__original_image, "read's error when it is given original for a file that isn't a picture."),
  text("read_index_cut", read__index_cut, "After a folder's INDEX.md that read shows in place of the folder, when the folder's listing doesn't fit after it.", { folder: "the folder" }),
  text("read_folder", read__folder, "The first line of what read answers for a folder.", { path: "the folder" }),
  text("read_folder_cut", read__folder_cut, "The last line of a folder's listing that is too long to show whole.", { entries: "how many entries are shown", one: "set when there is one" }),
  text("read_folder_counts", read__folder_counts, "The last line of a folder's listing.", { folders: "how many folders, like 1 folder or 3 folders", files: "how many files, like 1 file or 3 files", hidden: "how many hidden files and folders are left out, when any are" }),
  text("read_image", read__image, "What read answers for a picture, before the picture.", { path: READ_PATH, type: "its type, like image/png", width: "its width in pixels", height: "its height in pixels", bytes: "how many bytes it is" }),
  text("read_video", read__video, "What read answers for a video it sends whole, to a model that takes video, before the video.", { path: READ_PATH, type: "its type, like video/mp4", bytes: "how many bytes it is" }),
  text("read_video_frame", read__video_frame, "What read answers for a video, before its first frame: to a model that doesn't take video, or for a video too big to send whole.", { path: READ_PATH, type: "its type, like video/mp4", bytes: "how many bytes it is", limit: "how many bytes a video sent whole can be, when the model takes video but this one is too big" }),
  must("read_no_frame", read__no_frame, "read's error for a video whose first frame can't be read.", { path: READ_PATH, type: "its type, like video/mp4", bytes: "how many bytes it is" }),
  must("read_sound_off", read__sound_off, "read's error for a sound file, when the model doesn't take sound.", { path: READ_PATH, type: "its type, like audio/mpeg", bytes: "how many bytes it is" }),
  text("read_sound", read__sound, "What read answers for a sound file, to a model that takes sound, before the sound.", { path: READ_PATH, type: "its type, like audio/mpeg", bytes: "how many bytes it is", converted: "set when it was made into an MP3, because the model doesn't take its type or it was too big" }),
  must("read_sound_too_big", read__sound_too_big, "read's error for a sound file too big to send, even made into an MP3.", { path: READ_PATH, type: "its type, like audio/mpeg", bytes: "how many bytes it is", limit: "how many bytes a sound can be" }),
  must("read_sound_unconverted", read__sound_unconverted, "read's error for a sound file of a type the model doesn't take, or too big, that ffmpeg couldn't make into an MP3.", { path: READ_PATH, type: "its type, like audio/mpeg", bytes: "how many bytes it is" }),
  must("read_not_reduced", read__not_reduced, "read's error for a picture that can't be made small enough to send.", { path: READ_PATH, error: "why" }),
  must("read_not_decoded", read__not_decoded, "read's error for a picture that can't be decoded.", { path: READ_PATH }),
  text("read_md_images_off", read__md_images_off, "After what read answers for a Markdown file whose pictures aren't sent because pictures are off for read.", { images: READ_LIST }),
  text("read_md_images_over", read__md_images_over, "After what read answers for a Markdown file whose pictures don't fit in what one read can send.", { images: READ_LIST, bytes: "how many bytes of pictures one read can send" }),
  text("read_md_image_failed", read__md_image_failed, "After what read answers for a Markdown file, for each picture in it that can't be sent.", { image: "the picture as the file names it", error: "why" }),
  text("read_md_more_failed", read__md_more_failed, "After those, when more pictures than are named can't be sent.", { count: "how many more" }),
  text("read_md_more_images", read__md_more_images, "After what read answers for a Markdown file with more pictures in it than one read sends.", { count: "how many more", max: "how many one read sends" }),
  text("read_md_failed", read__md_failed, "After what read answers for a Markdown file whose pictures can't be looked for at all.", { error: "why" }),
  must("read_md_nul", read__md_nul, "Why a picture in a Markdown file can't be sent when its path has a NUL byte in it."),
  must("read_md_changed", read__md_changed, "Why the pictures in a Markdown file can't be looked for when the file changes while read reads it."),
];

const MCP_TYPE = "its type, when the server gave one";
const MCP_SIZE = "how big it is, like 512 bytes or 1.2 MB";
const MCP_URI = "the resource's address, when the server gave one";

export const MCP_TEXTS: readonly TextSpec[] = [
  text("mcp_unknown", mcp__unknown, "In an MCP tool's result, in place of content of a kind Shore doesn't know.", { type: "the kind the server called it, when it gave one" }),
  text("mcp_no_image", mcp__no_image, "In an MCP tool's result, in place of a picture the server sent nothing of."),
  text("mcp_no_audio", mcp__no_audio, "In an MCP tool's result, in place of audio the server sent nothing of."),
  text("mcp_audio", mcp__audio, "In an MCP tool's result, in place of audio, which Shore can't send a model.", { type: MCP_TYPE, size: MCP_SIZE }),
  text("mcp_image_type", mcp__image_type, "In an MCP tool's result, in place of a picture of a type models don't take.", { type: MCP_TYPE }),
  text("mcp_resource", mcp__resource, "In an MCP tool's result, a resource the server sent as text, with the text.", { uri: MCP_URI, text: "the resource's text" }),
  text("mcp_resource_binary", mcp__resource_binary, "In an MCP tool's result, in place of a resource that is neither text nor a picture.", { uri: MCP_URI, type: MCP_TYPE, size: MCP_SIZE }),
  text("mcp_resource_empty", mcp__resource_empty, "In an MCP tool's result, in place of a resource the server sent nothing of.", { uri: MCP_URI }),
  text("mcp_resource_link", mcp__resource_link, "In an MCP tool's result, a link to a resource.", { name: "its name, when the server gave one", uri: MCP_URI, type: MCP_TYPE }),
];

export const TOOL_COMMON_TEXTS: readonly TextSpec[] = [
  must("tool_dry_run", t__tools__common__dry_run, "The error of a tool, or one of its actions, that would change something, when it is called in a dry run.", { tool: "the tool, and its action when it has one" }),
];

export const ARG_COMMON_TEXTS: readonly TextSpec[] = [
];

export const FILE_TEXTS: readonly TextSpec[] = [
  must("file_path_form", t__tools__workspace__files__path_form, "The error of read for a file_path that is blank or has a NUL byte in it."),
  must("file_no_workspace", t__tools__workspace__files__no_workspace, "The error of a tool that works in the workspace when the character has none."),
  must("file_not_regular", t__tools__workspace__files__not_regular, "read's error for something that isn't a file, like a device.", { path: "the file's path" }),
  must("file_too_big", t__tools__workspace__files__too_big, "read's error for a picture, or a Markdown file it looks for pictures in, too big to read.", { path: "the file's path", kind: "what it is, as file_kind_image or file_kind_markdown has it", limit: "how many bytes it can be" }),
  must("file_changed", t__tools__workspace__files__changed, "read's error for a picture, or a Markdown file it looks for pictures in, that changed while it was read.", { path: "the file's path", kind: "what it is, as file_kind_image or file_kind_markdown has it" }),
  must("file_kind_image", t__tools__workspace__files__kind_image, "What file_too_big and file_changed call a picture."),
  must("file_kind_markdown", t__tools__workspace__files__kind_markdown, "What file_too_big and file_changed call a Markdown file read looks for pictures in."),
];

export const PICTURE_SEND_TEXTS: readonly TextSpec[] = [
  must("picture_send_unreadable", t__messages__sending__unreadable, "Why a picture the character put in a message can't be sent, when its file can't be read and says no more."),
  must("picture_send_too_big", t__messages__sending__too_big, "Why a picture or video the character put in a message can't be sent, when it is too big.", { bytes: "how many bytes it is", limit: "how many it can be", video: "set when it is a video" }),
  must("picture_send_type", t__messages__sending__type, "Why a file the character put in a message as a picture can't be sent, when it isn't one."),
  must("picture_send_too_many", t__messages__sending__too_many, "Why a picture the character put in a message can't be sent, when the message has too many.", { count: "how many are sent" }),
  must("picture_send_unsearched", t__messages__sending__unsearched, "Why the pictures the character put in a message weren't sent, when the workspace couldn't be searched for them.", { error: "why" }),
  must("picture_send_failed", t__messages__sending__failed, "Why a picture the character put in a message wasn't sent, when it was found but couldn't be kept.", { error: "why" }),
  must("picture_send_problem", t__messages__sending__problem, "Each picture in send_refused and start_refused.", { picture: "the picture as the message has it", problem: "why it can't be sent" }),
];

export const TOOL_RESULT_TEXTS: readonly TextSpec[] = [
  must("tool_invalid_args", t__tools__results__invalid_args, "A tool's result when it refuses what it was given.", { error: "why, as one of the tool's errors has it" }),
  must("tool_io", t__tools__results__io, "A tool's result when what it does fails.", { error: "why, as one of the tool's errors has it" }),
  must("tool_not_implemented", t__tools__results__not_implemented, "A tool's result when Shore can't run it here.", { tool: "the tool" }),
  must("tool_timed_out", t__tools__results__timed_out, "A tool's result when it ran out of time and stopped.", { seconds: "how many seconds it had", stopped: "set when what it printed before it stopped is known", output: "what it printed, its errors after tool_stderr" }),
  must("tool_timed_out_unconfirmed", t__tools__results__timed_out_unconfirmed, "A tool's result when it ran out of time and hasn't said it stopped.", { seconds: "how many seconds it had" }),
  text("tool_stderr", t__tools__results__stderr, "Before what a command wrote to its errors, in bash's result and in tool_timed_out.", { stderr: "what it wrote" }),
  must("tool_rejected", t__tools__results__rejected, "A tool's result when Shore refuses the call before running it.", { tool: "the tool", reason: "why, as the tool_arg_ texts or tool_not_offered have it" }),
  must("bash_background", t__tools__results__background, "Why Claude Code's Bash, which a character uses under claude_agent, is refused a command to run in the background.", {}),
  must("read_unreadable", t__tools__results__unreadable, "Why a harness's own file reader, which a character uses under claude_agent and agy, is refused a file the character's tools user can't read.", { path: "the file, as the call named it" }),
  must("tool_not_offered", t__tools__results__not_offered, "Why a call to a tool that is off is refused."),
  text("tool_media_unsaved", t__tools__results__media_unsaved, "After a tool's result when Shore couldn't keep a copy of one of its pictures.", { label: "what it is, like a picture's path or its type and size" }),
  text("tool_media_attached", t__tools__results__media_attached, "After a picture a tool's result sends.", { label: "what it is, like a picture's path or its type and size", file: "the file Shore keeps it in, when it has none of its own" }),
  text("tool_media_failed", t__tools__results__media_failed, "After a tool's result, for a picture that couldn't be sent.", { label: "what it is, like a picture's path or its type and size", error: "why" }),
  text("tool_media_skipped", t__tools__results__media_skipped, "After a tool's result, for pictures past what one result sends.", { labels: "the pictures, as list_and_more has them", off: "set when pictures are off for this tool", images: "how many pictures one result sends", bytes: "how many bytes of them" }),
  text("tool_media_left_out", t__tools__results__media_left_out, "In an MCP tool's error, for each picture it sent.", { label: "what it is, like a picture's path or its type and size" }),
  text("tool_media_full", t__tools__results__media_full, "After a picture read sends whole when asked for with original.", { label: "what it is, like a picture's path or its type and size", original: "the picture as it is, like 4000×3000 PNG", sent: "what was sent, with what it costs as tool_media_tokens has it", first_frame: "set when it is an animation" }),
  text("tool_media_reduced", t__tools__results__media_reduced, "After a picture read made smaller to send, when images.read.tell_model is on.", { label: "what it is, like a picture's path or its type and size", original: "the picture as it is, with what it would cost", sent: "what was sent, with what it costs", first_frame: "set when it is an animation", offer: "set when images.read.allow_original is on", path: "the picture's file, when it isn't its label" }),
  text("tool_media_preview", t__tools__results__media_preview, "On agy, between the small preview of a picture agy would not show the model whole and the picture itself, which agy saves to a file the model opens with its read_file.", { label: "what it is, like a picture's path or its type and size", preview: "the preview, like 171×107 JPEG", full: "the picture itself, like 2000×1250 JPEG" }),
  text("tool_media_tokens", t__tools__results__media_tokens, "What a picture costs, in tool_media_full and tool_media_reduced.", { count: "how many tokens", one: "set when it is one" }),
  text("tool_list_and_more", t__tools__results__list_and_more, "A list cut short, in tool_media_skipped and read's notes on Markdown pictures.", { list: "the first few, with \", \" between them", count: "how many more" }),
];

export const TOOL_OUTPUT_TEXTS: readonly TextSpec[] = [
  text("output_bash", t__tools__results__output__bash, "bash's result.", { code: "its exit status, when it exited", workdir: "where it ran", printed: "set when it printed anything", stdout: "what it printed", stderr: "what it wrote to its errors, after tool_stderr", reload: "prompt_reload, when it changed a file in the prompt" }),
];

export const MCP_ERROR_TEXTS: readonly TextSpec[] = [
  must("mcp_tool_error", t__mcp__errors__tool_error, "An MCP tool's result when the server says the call failed.", { tool: "the tool", error: "what the server sent" }),
  must("mcp_request_failed", t__mcp__errors__request_failed, "An MCP tool's result when the request to its server fails.", { server: "the server", error: "why" }),
  must("mcp_bad_arguments", t__mcp__errors__bad_arguments, "An MCP tool's result for arguments that aren't an object.", { tool: "the tool", args: "what it was given, as JSON" }),
  must("mcp_cancelled", t__mcp__errors__cancelled, "An MCP tool's result when it was stopped.", { tool: "the tool", server: "the server" }),
  must("mcp_unavailable", t__mcp__errors__unavailable, "An MCP tool's result when its server isn't connected.", { server: "the server" }),
];

export const TOOL_ARG_TEXTS: readonly TextSpec[] = [
  must("tool_arg_json", t__tools__arguments__schema__json, "In tool_rejected, when the model's arguments weren't JSON.", { why: "what the JSON parser said", chars: "how many characters arrived" }),
  must("tool_arg_not_object", t__tools__arguments__schema__not_object, "In tool_rejected, when the arguments weren't an object.", { given: "what they were, like an array or null" }),
  must("tool_arg_missing", t__tools__arguments__schema__missing, "In tool_rejected, for each argument the tool needs that wasn't given; they are joined with \"; \".", { argument: "the argument, in backticks" }),
  must("tool_arg_extra", t__tools__arguments__schema__extra, "In tool_rejected, for each argument the tool doesn't take.", { argument: "the argument, in backticks" }),
  must("tool_arg_type", t__tools__arguments__schema__type, "In tool_rejected, for an argument of the wrong type.", { argument: "the argument, in backticks", an: "set when the type starts with a vowel", type: "the type it must be, like string" }),
  must("tool_arg_enum", t__tools__arguments__schema__enum, "In tool_rejected, for an argument that isn't one of the values the tool takes.", { argument: "the argument, in backticks", allowed: "the values, with \", \" between them" }),
  must("tool_arg_format", t__tools__arguments__schema__format, "In tool_rejected, for an argument in the wrong format.", { argument: "the argument, in backticks", format: "the format, in quotes" }),
  must("tool_arg_other", t__tools__arguments__schema__other, "In tool_rejected, for any other way an argument doesn't fit.", { argument: "the argument, in backticks", problem: "what the schema checker said", keyword: "the rule it broke" }),
];

export const PIN_TEXTS: readonly TextSpec[] = [
  text("pin_output_cut", t__engine__pins__output_cut, "After the part of a command project file's output that fits, when the rest doesn't.", { limit: "how much a project file can be: a size, like 32 KB", total: "how much it printed" }),
  text("pin_killed", t__engine__pins__killed, "After a command project file's output when it was killed."),
  text("pin_exit_status", t__engine__pins__exit_status, "After a command project file's output when it failed.", { code: "its exit status" }),
  text("pin_timed_out", t__engine__pins__timed_out, "In place of a command project file's output when it ran out of time.", { limit: `its time limit, ${EXACT}, like 30 seconds` }),
  text("pin_not_run", t__engine__pins__not_run, "In place of a command project file's output when it couldn't be run.", { error: "why" }),
  text("pin_silent", t__engine__pins__silent, "In place of a command project file's output when it printed nothing."),
  text("pin_file_unshown", t__engine__pins__file_unshown, "In place of a project file that isn't text.", { path: "the file", reason: "why, as pin_is_picture or pin_not_utf8 has it" }),
  text("pin_file_cut", t__engine__pins__file_cut, "After the part of a project file that fits, when the rest doesn't.", { limit: "how much a project file can be: a size, like 32 KB", total: "how big the file is", path: "the file" }),
  must("pin_is_picture", t__engine__pins__is_picture, "Why a project file isn't shown, or can't be added, when it is a picture."),
  must("pin_not_utf8", t__engine__pins__not_utf8, "Why a project file isn't shown, or can't be added, when it isn't text."),
  must("pin_no_index", t__engine__pins__no_index, "Why a link to a folder can't be a project file, when the folder has no INDEX.md.", { link: "the link", folder: "the folder", index: "the file it needs, INDEX.md" }),
  must("pin_not_file", t__engine__pins__not_file, "Why something that isn't a file can't be a project file.", { file: "what was given", folder: "set when it is a folder" }),
  must("pin_missing", t__engine__pins__missing, "Why a file that doesn't exist can't be a project file.", { file: "what was given", link: "the file of its name Shore found, when it found one", why: "what the search by name found, when it found none" }),
  must("pin_too_big", t__engine__pins__too_big, "Why a file too big can't be a project file.", { file: "the file", size: "how big it is", limit: "how big a project file can be" }),
  must("pin_not_text", t__engine__pins__not_text, "Why a file that isn't text can't be a project file.", { file: "the file", reason: "why, as pin_is_picture or pin_not_utf8 has it" }),
  must("pin_too_many", t__engine__pins__too_many, "Why files can't be project files together when they are too big together.", { total: "how big they are together", limit: "how big a thread's project files can be together" }),
];

export const MISC_TOOL_TEXTS: readonly TextSpec[] = [
  must("shell", tools__bash__shell, "What a character's shell has from Shore: its chat logs and the shore self commands. It follows bash's description, and under claude_agent and agy goes at the end of the system prompt.", { user: "the user's name", char: "the character's name" }),
  must("bash_command_form", t__tools__answers__bash_command_form, "bash's error for a command that is blank or has a NUL byte in it."),
  must("bash_workdir_form", t__tools__answers__bash_workdir_form, "bash's error for a workdir with a NUL byte in it."),
  must("bash_not_run", t__tools__answers__bash_not_run, "bash's error when the command couldn't be started.", { workdir: "where it was to run", error: "why" }),
  must("workspace_not_made", t__tools__answers__workspace_not_made, "The error of bash or apply_patch when the character has no workspace yet and it can't be made.", { dir: "the workspace folder", user: "the user the tools run as, or empty when they run as the daemon's", error: "why" }),
  must("check_timed_out", t__tools__answers__check_timed_out, "Why an alarm's check failed, when it ran out of time."),
  must("check_not_run", t__tools__answers__check_not_run, "Why an alarm's check failed, when it couldn't be started.", { error: "why" }),
  must("check_failed", t__tools__answers__check_failed, "Why an alarm's check failed, when it exited with an error.", { code: "its exit status", said: "what it wrote to its errors, cut at 500 characters, when it wrote any" }),
  text("check_cut", t__tools__answers__check_cut, "An alarm check's output or error, or why a wake failed, cut short.", { text: "the part kept" }),
];

export const NAME_TEXTS: readonly TextSpec[] = [
  must("names_many", t__tools__workspace__names__many, "Why a link to a file or folder by name can't be followed when more than one fits it.", { count: "how many fit", folders: "set when they are folders", shown: "links to the first few, with \", \" between them", more: "how many more fit, when not all are shown" }),
  must("names_none", t__tools__workspace__names__none, "Why a link to a file or folder by name can't be followed when nothing fits it.", { file: "set when a file was looked for", folder: "set when a folder was looked for", close: "links to names close to it, with \", \" between them, when there are any" }),
  must("names_not_shown", t__tools__workspace__names__not_shown, "Why a link to a picture can't be shown when what it names isn't one.", { folder: "set when it names a folder", path: "what it names", kind: "what it should be, as names_picture or names_picture_or_video has it", suggestion: "a link to a picture with the same name, when there is one" }),
  must("names_picture", t__tools__workspace__names__picture, "What names_not_shown says a picture in a Markdown file should be."),
  must("names_picture_or_video", t__tools__workspace__names__picture_or_video, "What names_not_shown says a picture in a message should be."),
  must("names_no_file", t__tools__workspace__names__no_file, "Why a link like [[]] can't be followed."),
  must("names_tried_as", t__tools__workspace__names__tried_as, "Why read can't find a file by its name, after it tried the path as a link.", { link: "the link it tried", error: "why that failed" }),
  must("names_link_failed", t__tools__workspace__names__link_failed, "read's error for a link it can't follow.", { link: "the link", error: "why" }),
];

export const THREAD_REFUSAL_TEXTS: readonly TextSpec[] = [
  must("threads_exists", t__tools__threads__threads__answers__exists, "shore self thread's error for a name another thread has.", { thread: "the thread's name, in quotes", character: "the character's name" }),
  must("threads_not_found", t__tools__threads__threads__answers__not_found, "The error for a thread the character doesn't have, or has archived.", { thread: "the thread's name, in quotes", character: "the character's name" }),
  must("projects_file_command_empty", t__tools__self__file_command_empty, "shore self project's error for a file that is only a !."),
  must("projects_file_command_lines", t__tools__self__file_command_lines, "shore self project's error for a command file of more than one line.", { pin: "the command, in quotes" }),
  must("projects_file_path_empty", t__tools__self__file_path_empty, "shore self project's error for a file with no path."),
  must("projects_file_leaves", t__tools__self__file_leaves, "shore self project's error for a file with .. in its path.", { pin: "the file, in quotes" }),
  must("projects_file_bang", t__tools__self__file_bang, "shore self project's error for a file whose path starts with !.", { path: "the file" }),
  must("projects_files_too_many", t__tools__self__files_too_many, "shore self project's error for more files than a project can have.", { count: "how many it can have" }),
  must("projects_files_no_bash", t__tools__self__files_no_bash, "shore self project's error for a command file added by a character without bash.", { pins: "the commands, with \", \" between them" }),
  must("projects_file_in_prompt", t__tools__self__file_in_prompt, "Why a file can't be one of a project's files, in projects_files_unloadable, when it is already in the character's prompt.", { path: "the file" }),
  must("projects_files_unloadable", t__tools__self__files_unloadable, "shore self project's error for files it can't find or load.", { one: "set when it is one file", problems: "each file's problem, after \"- \", one to a line" }),
];

const TOOL_TEXTS_SHIPPED: Readonly<Record<string, { description: string; parameters: Readonly<Record<string, string>> }>> = {
  read: { description: tools__workspace__read__read, parameters: { file_path: tools__workspace__read__file_path, offset: tools__workspace__read__offset, limit: tools__workspace__read__limit, original: tools__workspace__read__original } },
  bash: { description: tools__bash__bash, parameters: { command: tools__bash__command, workdir: tools__bash__workdir } },
};

const TOOL_VALUES = { user: "the user's name", char: "the character's name", character_name: "the character's name", "<tool>": "a tool's own name, such as {{read}}, while that tool is on" };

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
  text("self_thread_started", t__tools__self__thread_started, "What shore self thread new answers once it starts a thread.", { thread: "its id", label: "its label, or its id when it has none", project: "its project, when it is in one", user: "the user's name" }),
  must("self_thread_no_text", t__tools__self__thread_no_text, "shore self thread new's error when there is no first message."),
  text("self_alarm_set", t__tools__self__alarm_set, "What shore self alarm add answers once it sets an alarm.", { id: "its number", when: `when it goes off first: ${WHEN}`, every: "how often it repeats, when it does", project: "its project, when it has one", check: "its check, when it has one" }),
  text("self_alarm_line", t__tools__self__alarm_line, "One alarm in what shore self alarm list answers.", { id: "its number", when: `when it goes off next: ${WHEN}`, every: "how often it repeats, when it does", project: "its project, when it has one", check: "its check, when it has one", note: "its note", failed: "why its check failed last time, when it did", failed_at: `when that was: ${WHEN}`, wake_failed: "why waking the character failed last time, when it did and is to be tried again", wake_failed_at: `when that was: ${WHEN}` }),
  text("self_alarm_none", t__tools__self__alarm_none, "What shore self alarm list answers when there are no alarms."),
  text("self_alarm_cancelled", t__tools__self__alarm_cancelled, "What shore self alarm cancel answers once it cancels an alarm.", { id: "its number", note: "its note" }),
  must("self_alarm_id_form", t__tools__self__alarm_id_form, "shore self alarm cancel's error for an ID that isn't a number."),
  must("self_alarm_no_when", t__tools__self__alarm_no_when, "shore self alarm add's error when no time is given."),
  must("alarms_when_form", t__tools__self__when_form, "shore self alarm add's error for a WHEN it can't read.", { when: "what was given" }),
  must("alarms_when_past", t__tools__self__when_past, "shore self alarm add's error for a WHEN that has passed.", { when: "what was given" }),
  must("alarms_every_form", t__tools__self__every_form, "shore self alarm add's error for an --every it can't read.", { every: "what was given" }),
  must("alarms_note_empty", t__tools__self__note_empty, "shore self alarm add's error for an alarm with no note."),
  must("alarms_note_long", t__tools__self__note_long, "shore self alarm add's error for a note that is too long.", { max: "how long a note can be" }),
  must("alarms_not_found", t__tools__self__alarm_not_found, "shore self alarm cancel's error for an alarm there isn't.", { id: "the number given" }),
  text("self_project_made", t__tools__self__project_made, "What shore self project new answers once it makes a project.", { name: "its name", project: "its id", folder: "the folder it is in, when it is in one", files: "its files, with \", \" between them, when it has any" }),
  text("self_project_changed", t__tools__self__project_changed, "What shore self project edit answers once it changes a project.", { name: "its name", changes: "what changed, as the self_change_ texts have it, with \"; \" between them" }),
  text("self_change_name", t__tools__self__change_name, "In self_project_changed, for a new name.", { name: "the new name" }),
  text("self_change_instructions", t__tools__self__change_instructions, "In self_project_changed, for its instructions.", { set: "set when it had none before", cleared: "set when it has none now" }),
  text("self_change_files", t__tools__self__change_files, "In self_project_changed, for its files.", { files: "its files now, with \", \" between them, when it has any" }),
  text("self_change_folder", t__tools__self__change_folder, "In self_project_changed, for the folder it is in.", { folder: "the folder it is in now, when it is in one" }),
  text("self_project_unchanged", t__tools__self__project_unchanged, "What shore self project edit answers when nothing changed.", { name: "its name" }),
  text("self_project_line", t__tools__self__project_line, "One project in what shore self project list answers.", { name: "its name", project: "its id", folder: "the folder it is in, when it is in one", archived: "set when it is archived", count: "how many threads are in it", one: "set when that is one", instructions: "its instructions, when it has any", files: "its files, with \", \" between them, when it has any" }),
  text("self_project_none", t__tools__self__project_none, "What shore self project list answers when there are no projects."),
  must("self_project_no_name", t__tools__self__project_no_name, "shore self project edit's error when no project is named."),
  must("projects_name_empty", t__tools__self__name_empty, "The error for a project with no name."),
  must("projects_name_long", t__tools__self__name_long, "The error for a project name that is too long.", { max: "how long a name can be" }),
  must("projects_name_control", t__tools__self__name_control, "The error for a project name with control characters."),
  must("projects_folder_long", t__tools__self__folder_long, "The error for a folder name that is too long.", { max: "how long a folder name can be" }),
  must("projects_folder_control", t__tools__self__folder_control, "The error for a folder name with control characters."),
  must("projects_folder_not_found", t__tools__self__folder_not_found, "The error for a folder no project is in.", { folder: "what was given, in quotes" }),
  must("projects_not_found", t__tools__self__project_not_found, "The error for a project there isn't.", { project: "what was given, in quotes" }),
  must("projects_exists", t__tools__self__project_exists, "The error for a project name another project has.", { project: "the name, in quotes" }),
  must("projects_archived", t__tools__self__project_archived, "The error for changing or using an archived project.", { project: "its name, in quotes", user: "the user's name" }),
  must("self_unavailable", t__tools__self__unavailable, "The error of a shore self command where Shore can't run it."),
];

export const TEXTS: readonly TextSpec[] = [...SELF_TEXTS, ...MESSAGE_TEXTS, ...VALUE_TEXTS, ...SYSTEM_TEXTS, ...TOOL_TEXTS, ...OTHER_TEXTS, ...IMAGE_TEXTS, ...MEDIA_TEXTS, ...READ_TEXTS, ...MCP_TEXTS, ...TOOL_COMMON_TEXTS, ...ARG_COMMON_TEXTS, ...FILE_TEXTS, ...PICTURE_SEND_TEXTS, ...TOOL_RESULT_TEXTS, ...TOOL_OUTPUT_TEXTS, ...MCP_ERROR_TEXTS, ...TOOL_ARG_TEXTS, ...PIN_TEXTS, ...MISC_TOOL_TEXTS, ...NAME_TEXTS, ...THREAD_REFUSAL_TEXTS];

export const TEXT_SPECS: ReadonlyMap<string, TextSpec> = new Map(TEXTS.map((spec) => [spec.name, spec]));

export function shippedText(name: string): string {
  const spec = TEXT_SPECS.get(name);
  if (spec === undefined) throw new Error(`Shore has no text named "${name}"`);
  return spec.shipped;
}
