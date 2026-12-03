use crate::completion::{Completes, provider_names, values};
use clap::{Args, Parser, Subcommand, ValueEnum};
use clap_complete::Shell;
use shore_common::protocol::operations::{
    ActivateSession, BackgroundModelTarget, CallLogArgs, CheckConfiguration, CompactArgs,
    CompactConversation, ConfigArgs, Configuration, ConfigurationSchema, ConversationLog,
    ConversationLogArgs, DeleteMessages, DeleteMessagesArgs, DiagnosticCountArgs, EditMessage,
    EditMessageArgs, EmptyOperationArgs, ExecuteTool, FavoriteModel, FavoriteModelArgs, GetMessage,
    GetMessageArgs, Halt, HaltArgs, InjectSystem, InjectSystemArgs, InspectCalls, InspectModel,
    InspectSegments, ListMarks, ListMarksArgs, ListModels, ListModelsArgs, ListProviderModels,
    ListProviders, ListTexts, MarkArgs, MarkKind, MarkReply, MarkTextsSeen, MessageReferences,
    ModelInfoArgs, ModelPreferenceScope, ModelSettings, ModelSettingsArgs, Operation,
    PingKeepalive, Presence, PresenceArgs, ProviderArgs, ProviderModelsArgs, ReadErrorLog,
    ReadStatus, ReadSubagentTraces, ReadTranscript, ReadWakeLog, RefreshAllProviderModels,
    RefreshProviderModels, ResetModel, ResetModelArgs, RunToolArgs, SegmentAction, SegmentsArgs,
    SetActive, SetDormant, SetModelSetting, SetModelSettingArgs, StartWake, SubagentTraceArgs,
    SwitchModel, SwitchModelArgs, ToolAccessListing, TranscriptArgs, TranscriptSource, UnmarkArgs,
    UnmarkReply,
};
use shore_common::protocol::types::Role;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const LEADING_HEADING: &str = "Options — must come before the command";

#[derive(Parser, Debug)]
#[command(
    name = "shore",
    about = "Shore chat client",
    disable_help_subcommand = true,
    disable_version_flag = true
)]
pub(crate) struct Cli {
    /// Character to talk to
    #[arg(
        long,
        short = 'c',
        env = "SHORE_CHARACTER",
        help_heading = LEADING_HEADING,
        add = values(Completes::Characters)
    )]
    pub character: Option<String>,

    /// Thread to talk in
    #[arg(
        long,
        short = 't',
        env = "SHORE_THREAD",
        help_heading = LEADING_HEADING,
        add = values(Completes::Threads)
    )]
    pub thread: Option<String>,

    /// The daemon's address, such as https://shore.example or my-computer (port 7340 unless given); overrides discovery
    #[arg(long, env = "SHORE_ADDR", help_heading = LEADING_HEADING)]
    pub addr: Option<String>,

    /// Print version, plus the version of the daemon it connects to
    #[arg(short = 'V', long)]
    pub version: bool,

    #[command(subcommand)]
    pub command: Option<CliCommand>,
}

const LEADING_FLAGS: [(&str, &str); 5] = [
    ("--character", "--character"),
    ("-c", "--character"),
    ("--thread", "--thread"),
    ("-t", "--thread"),
    ("--addr", "--addr"),
];

const NAMED_BY_USE: [&str; 3] = ["model", "character", "thread"];

/// Words people reach for when the bare command is already the listing.
const LISTING_VERBS: [&str; 4] = ["list", "ls", "all", "show"];

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FlagProblem {
    Misplaced(&'static str),
    BareName(&'static str, String),
    AlreadyLists(&'static str, String),
    NeedsEquals(&'static str, String),
}

const TARGET_TAKES_EQUALS: [(&str, &[&str]); 2] =
    [("--background", &["all", "wake"]), ("--subagent", &["all"])];

fn target_taking_equals(spelled: &str) -> Option<&'static str> {
    TARGET_TAKES_EQUALS
        .iter()
        .find(|&&(flag, _)| flag == spelled)
        .map(|&(flag, _)| flag)
}

fn separated_target_value(flag: &str, token: &str) -> bool {
    TARGET_TAKES_EQUALS
        .iter()
        .any(|&(named, values)| named == flag && values.contains(&token))
}

fn separated_model_target(argv: &[String]) -> Option<FlagProblem> {
    let verb_index = argv.windows(2).position(|pair| {
        matches!(
            pair,
            [command, verb]
                if command == "model"
                    && matches!(verb.as_str(), "use" | "info" | "setting" | "reset")
        )
    })?;
    let verb = argv.get(verb_index.checked_add(1)?)?.as_str();
    let args = argv.get(verb_index.checked_add(2)?..)?;
    let mut separated = Vec::new();

    for pair in args.windows(2) {
        let [flag_token, value] = pair else {
            continue;
        };
        let Some(flag) = target_taking_equals(flag_token) else {
            continue;
        };
        if value.starts_with('-') {
            continue;
        }
        if separated_target_value(flag, value) {
            return Some(FlagProblem::NeedsEquals(flag, value.clone()));
        }
        separated.push((flag, value));
    }

    let mut skip_value = false;
    let mut positional_count: usize = 0;
    for token in args {
        if skip_value {
            skip_value = false;
            continue;
        }
        if token == "--model" {
            skip_value = true;
            continue;
        }
        if !token.starts_with('-') {
            positional_count = positional_count.checked_add(1)?;
        }
    }
    let max_positionals = match verb {
        "use" | "info" => 1,
        "setting" if args.iter().any(|arg| arg == "--reset") => 1,
        "setting" => 2,
        "reset" => 0,
        _ => return None,
    };
    if positional_count <= max_positionals {
        return None;
    }
    separated
        .into_iter()
        .next()
        .map(|(flag, value)| FlagProblem::NeedsEquals(flag, value.clone()))
}

pub(crate) fn leading_flag_named(spelled: &str) -> Option<&'static str> {
    LEADING_FLAGS
        .iter()
        .find(|&&(spelling, _)| spelling == spelled)
        .map(|&(_, canonical)| canonical)
}

pub(crate) fn flag_problem<I, S>(argv: I) -> Option<FlagProblem>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let collected_argv = argv
        .into_iter()
        .map(|arg| arg.as_ref().to_owned())
        .collect::<Vec<_>>();
    if let Some(problem) = separated_model_target(&collected_argv) {
        return Some(problem);
    }
    let mut words: Vec<String> = Vec::new();
    let mut flagged = false;
    let mut expecting_value = false;

    for token in collected_argv.iter().skip(1).map(String::as_str) {
        if token == "--" {
            break;
        }
        if expecting_value {
            expecting_value = false;
            continue;
        }
        let spelled = token.split('=').next().unwrap_or(token);
        if let Some(flag) = leading_flag_named(spelled) {
            if words.is_empty() {
                expecting_value = !token.contains('=');
                continue;
            }
            return Some(FlagProblem::Misplaced(flag));
        }
        if token.starts_with('-') {
            flagged = true;
        } else {
            words.push(token.to_owned());
        }
    }

    bare_name(&words, flagged)
}

fn bare_name(words: &[String], flagged: bool) -> Option<FlagProblem> {
    if flagged {
        return None;
    }
    let command = words.first()?;
    let name = words.get(1)?;
    let known = NAMED_BY_USE
        .iter()
        .copied()
        .find(|candidate| *candidate == command.as_str())?;
    if names_a_subcommand(command, name) {
        return None;
    }
    if LISTING_VERBS.contains(&name.as_str()) {
        return Some(FlagProblem::AlreadyLists(known, name.clone()));
    }
    Some(FlagProblem::BareName(known, name.clone()))
}

fn names_a_subcommand(command: &str, word: &str) -> bool {
    use clap::CommandFactory;
    Cli::command()
        .find_subcommand(command)
        .is_some_and(|parent| {
            parent.get_subcommands().any(|sub| {
                sub.get_name() == word || sub.get_all_aliases().any(|alias| alias == word)
            })
        })
}

pub(crate) fn report_flag_problem(problem: &FlagProblem) -> std::process::ExitCode {
    match *problem {
        FlagProblem::Misplaced(flag) => {
            crate::output::print_error(&format!("{flag} has to come before the command"));
            cli_err!();
            cli_err!("  shore {flag} <value> <command>");
        }
        FlagProblem::BareName(command, ref name) => {
            crate::output::print_error(&format!("select a name with `shore {command} use`"));
            cli_err!();
            cli_err!("  shore {command} use {name}");
        }
        FlagProblem::AlreadyLists(command, ref name) => {
            crate::output::print_error(&format!(
                "`shore {command}` has no `{name}` — it is already the listing"
            ));
            cli_err!();
            cli_err!("  shore {command}");
        }
        FlagProblem::NeedsEquals(flag, ref value) => {
            crate::output::print_error(&format!("{flag} takes its value with an ="));
            cli_err!();
            cli_err!("  {flag}={value}");
            cli_err!();
            cli_err!("  bare {flag} means all of them");
        }
    }
    std::process::ExitCode::FAILURE
}

fn message_ref(raw: &str) -> Result<String, String> {
    if raw.starts_with("--") {
        Err(format!("'{raw}' is not a message reference"))
    } else {
        Ok(raw.to_owned())
    }
}

#[derive(Subcommand, Debug)]
pub(crate) enum CliCommand {
    /// Send or change messages
    #[command(display_order = 1)]
    Msg {
        #[command(subcommand)]
        command: MsgCommand,
    },

    /// Show the conversation
    #[command(display_order = 9)]
    Log {
        /// Message reference — show a single message (last, -1, 3, etc.)
        #[arg(allow_hyphen_values = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
        msg_ref: Option<String>,

        /// Number of turns to show
        #[arg(short = 'n', long = "turns", default_value = "64")]
        count: u32,

        /// Read a segment of compacted turns instead of the current context
        #[arg(short = 's', long, conflicts_with_all = ["msg_ref", "follow"], add = values(Completes::Segments))]
        segment: Option<u32>,

        /// Show only messages from one role
        #[arg(long, value_enum)]
        role: Option<LogRole>,

        /// Follow mode: keep listening for new messages
        #[arg(short = 'f', long)]
        follow: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,

        /// Output only message content (no metadata)
        #[arg(long)]
        content: bool,

        /// Also show reasoning/thinking blocks (hidden by default)
        #[arg(long)]
        reasoning: bool,

        /// Also show tool calls and their results (hidden by default)
        #[arg(long)]
        tools: bool,

        /// Also show the tools subagents call, in --follow (hidden by default)
        #[arg(long = "subagent-tools")]
        subagent_tools: bool,
    },

    /// Compact the conversation now, moving its older turns into a segment
    ///
    /// A reply you haven't read yet stays, with everything after it. `shore log
    /// --segment N` reads a segment.
    #[command(display_order = 2)]
    Compact {
        /// How many of your latest turns to keep; 0 keeps none. Defaults to
        /// compaction.keep_recent_turns
        keep_turns: Option<u32>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// List the segments of compacted turns, or label, note or exclude one
    #[command(display_order = 3)]
    Segments {
        #[command(subcommand)]
        subcommand: Option<SegmentsCommand>,

        /// Output raw JSON
        #[arg(long, global = true)]
        json: bool,
    },

    /// See what the daemon did behind the conversation: model calls, wakes,
    /// subagent runs and errors
    #[command(display_order = 10)]
    Trace {
        #[command(subcommand)]
        subcommand: Option<TraceCommand>,
    },

    /// List characters, or switch to another one
    #[command(display_order = 3)]
    Character {
        #[command(subcommand)]
        subcommand: Option<CharacterCommand>,

        /// Superseded by `shore character info`
        #[arg(long, hide = true)]
        info: bool,

        /// Output raw JSON
        #[arg(long, global = true)]
        json: bool,
    },

    /// List conversation threads, or switch to another one
    #[command(display_order = 4)]
    Thread {
        #[command(subcommand)]
        subcommand: Option<ThreadCommand>,

        /// Output raw JSON
        #[arg(long, global = true)]
        json: bool,
    },

    /// Export one character to a file, or back everything up into a folder with
    /// --all
    #[command(display_order = 9)]
    Export {
        /// Character to export
        #[arg(required_unless_present = "all", conflicts_with = "all", add = values(Completes::Characters))]
        character: Option<String>,

        /// Back up every character and the global configuration into a folder;
        /// exporting into the same folder again only sends what changed
        #[arg(long)]
        all: bool,

        /// With --all, send everything again instead of only what changed
        #[arg(long, requires = "all")]
        full: bool,

        /// With --all, also back up the provider keys stored on the daemon;
        /// the backup then holds them in plain text
        #[arg(long, requires = "all")]
        include_secrets: bool,

        /// Where to save it on this machine (defaults to `<character>.shore.tar`,
        /// or the folder `shore-backup` with --all)
        #[arg(short, long)]
        output: Option<PathBuf>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Import a character's export file or a backup; existing characters and
    /// files are never overwritten
    #[command(display_order = 9)]
    Import {
        /// An export file or backup folder made by `shore export`, on this machine
        #[arg(value_name = "FILE")]
        archive: PathBuf,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Show daemon and session status
    #[command(display_order = 7)]
    Status {
        /// Show only one section; every section is shown by default
        #[arg(long, add = values(Completes::Sections))]
        section: Option<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Show the statuses your characters see for you, and turn them on or off
    #[command(display_order = 7)]
    Presence {
        /// Statuses to turn on, new or used before; one already on keeps its time
        #[arg(value_name = "STATUS", add = values(Completes::Statuses))]
        on: Vec<String>,

        /// A status to turn off; repeat it for more
        #[arg(long, value_name = "STATUS", add = values(Completes::StatusesOn))]
        off: Vec<String>,

        /// Turn every status off, apart from any this command turns on
        #[arg(long)]
        clear: bool,

        /// A status to stop offering, for a typo; repeat it for more
        #[arg(long, value_name = "STATUS", add = values(Completes::Statuses))]
        forget: Vec<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Stop everything at once: cut off every model call in flight and start none, nor any wake or trigger check, until `shore resume`
    #[command(display_order = 7)]
    Stop {
        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Let Shore call models and start wakes and trigger checks again after `shore stop`
    #[command(display_order = 7)]
    Resume {
        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Start a wake, make the character dormant or awake, or run a tool, by hand
    #[command(display_order = 11)]
    Debug {
        #[command(subcommand)]
        subcommand: Option<DebugCommand>,
    },

    /// List models, switch the one in use, or change its settings
    #[command(args_conflicts_with_subcommands = true)]
    #[command(display_order = 4)]
    Model {
        #[command(subcommand)]
        subcommand: Option<ModelCommand>,

        /// Include hidden discovered models in the list
        #[arg(long)]
        all: bool,

        /// List only favorited models
        #[arg(long, short = 'f', conflicts_with = "all")]
        favorites: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,

        /// Superseded by `shore model info`
        #[arg(long, hide = true)]
        info: bool,

        /// Superseded by `shore model reset`
        #[arg(long, hide = true)]
        reset: bool,
    },

    /// List providers with their keys and logins; add, change or remove one
    #[command(args_conflicts_with_subcommands = true, add = provider_names())]
    #[command(display_order = 5)]
    #[command(
        after_help = "One provider:\n  shore provider <name>                      its transport, keys or logins, and catalog\n  shore provider <name> auth [--add [NAME]]  list its keys or logins, or add one (a key is asked for without echo; a login signs in through a link)\n  shore provider <name> auth <key> --test | --disable | --enable | --rename NEW | --replace | --remove\n  shore provider <name> auth <login> --login  sign a login in again\n  shore provider <name> auth --order a,b     the order keys are tried in\n  shore provider <name> use <key> | --auto   use only this key or login, or go back to choosing\n  shore provider <name> limit <key> --spend 20/month | off\n  shore provider <name> limit <login> --session 80% --weekly 50% | off\n  shore provider <name> set <setting> <value>  base-url, sdk, discover, ignore-models, ...\n  shore provider <name> enable | disable | remove | models | refresh\n\n`shore provider <name> --help` has the details."
    )]
    Provider {
        #[command(subcommand)]
        subcommand: Option<ProviderCommand>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Show or modify configuration
    #[command(args_conflicts_with_subcommands = true)]
    #[command(display_order = 6)]
    Config {
        #[command(subcommand)]
        subcommand: Option<ConfigCommand>,

        /// Print the config directory path
        #[arg(long)]
        path: bool,

        /// Validate configuration and show warnings
        #[arg(long)]
        check: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,

        /// Output as TOML (suitable for pasting into a config file)
        #[arg(long, conflicts_with_all = ["json", "check"])]
        toml: bool,

        /// Include keys whose value matches the built-in default (shown dimmed)
        #[arg(long, short = 'a')]
        all: bool,
    },

    /// Show token usage statistics and costs
    #[command(display_order = 8)]
    Usage {
        #[command(subcommand)]
        subcommand: Option<UsageCommand>,

        /// Time period: "today", "week", "month", "all", or a count back like
        /// "4h", "7d", "2w", "1M". Defaults to the current budget window when
        /// a budget is configured, else today
        #[arg(long, global = true, add = values(Completes::UsagePeriods))]
        last: Option<String>,

        /// Filter by provider
        #[arg(long, global = true, add = values(Completes::UsageProviders))]
        provider: Option<String>,

        /// Filter by configured API key name ("unknown" matches older rows)
        #[arg(long, global = true, add = values(Completes::UsageApiKeys))]
        api_key: Option<String>,

        /// Filter by model
        #[arg(long, global = true, add = values(Completes::UsageModels))]
        model: Option<String>,

        /// Only calls made for this, such as message (a reply), wake, subagent
        /// or compaction
        #[arg(long, global = true, add = values(Completes::CallTypes))]
        call_type: Option<String>,

        /// Output raw JSON
        #[arg(long, global = true)]
        json: bool,
    },

    /// Generate shell completions
    #[command(display_order = 12)]
    Completions {
        /// Shell to generate completions for
        shell: Shell,
    },

    /// Sign this CLI in to a daemon with its password
    ///
    /// The CLI then keeps its own sign-in for that address. A daemon with no
    /// password yet asks you to choose one.
    #[command(name = "sign-in", display_order = 13)]
    SignIn {
        /// The daemon's address, such as https://shore.example or my-computer (port 7340 unless given)
        #[arg(value_name = "ADDRESS")]
        address: String,

        /// What the daemon's list of devices calls this CLI; this computer's name
        /// unless given
        #[arg(long, value_name = "NAME")]
        name: Option<String>,

        /// Read the password from standard input, e.g. piped from a password manager
        #[arg(long)]
        stdin: bool,
    },

    /// List the browsers, CLIs and automation keys signed in, sign one out, or
    /// make a sign-in link
    #[command(display_order = 14)]
    Devices {
        #[command(subcommand)]
        subcommand: Option<DevicesCommand>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum DevicesCommand {
    /// Sign a browser, CLI or automation key out
    #[command(name = "sign-out")]
    SignOut {
        /// The device's id, as `shore devices` lists it
        id: String,
    },
    /// Print a one-time link that signs a browser in
    Link {
        /// The address the browser opens, if not the one this CLI uses
        #[arg(long, value_name = "ADDRESS")]
        address: Option<String>,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum MsgCommand {
    /// Send a message
    Send {
        /// The message text
        message: Vec<String>,

        /// Attach image file(s) to the message
        #[arg(short = 'i', long = "image", value_hint = clap::ValueHint::FilePath)]
        images: Vec<String>,

        /// Inject as a system instruction instead of a user message
        #[arg(long)]
        system: bool,
    },

    /// Regenerate the last reply: write a fresh one that doesn't see the earlier ones
    Regen {
        /// Ask for another take instead: the new reply sees the earlier ones
        /// and is asked for something different. Nothing is disliked
        #[arg(long)]
        another_take: bool,

        /// Another take, told why the shown reply missed. The shown reply is
        /// kept as disliked, with this reason
        #[arg(short, long, alias = "guidance", short_alias = 'g')]
        reason: Option<String>,

        /// A reason tag from marks.dislike_tags in your config, alone or
        /// with --reason; repeat for more
        #[arg(long = "tag", value_name = "TAG", add = values(Completes::MarkTags))]
        tags: Vec<String>,
    },

    /// Like a reply, or words in it
    Like(MarkOptions),

    /// Dislike a reply, or words in it
    Dislike(MarkOptions),

    /// Remove a like or dislike from a reply, or from words in it
    Unmark {
        /// Reply reference (last, -1, 3, or a message id, compacted ones
        /// included); defaults to the latest reply
        #[arg(allow_negative_numbers = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
        msg_ref: Option<String>,

        /// One-based attempt of the reply; defaults to the one shown
        #[arg(short, long)]
        attempt: Option<u64>,

        /// The marked words; left off, the mark on the whole reply goes
        #[arg(short, long)]
        phrase: Option<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Show the likes and dislikes on a reply's attempts
    Marks {
        /// Reply references (last, -1, 3, or message ids, compacted ones
        /// included); defaults to the latest reply
        #[arg(allow_negative_numbers = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
        msg_refs: Vec<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// List or select alternate responses for the latest assistant message
    Alt {
        /// Selector: list, prev, next, last, first, or 1-based alternate position
        #[arg(allow_hyphen_values = true, value_parser = message_ref, add = values(Completes::AltSelectors))]
        selector: Option<String>,

        /// Assistant message reference (defaults to latest assistant)
        #[arg(long = "ref", allow_hyphen_values = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
        msg_ref: Option<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Replace the content of a message (last, -1, 3, etc.)
    Edit {
        /// Message reference (last, -1, -2, 3, etc.)
        #[arg(allow_hyphen_values = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
        msg_ref: String,

        /// New content. Left off, the message opens in $EDITOR for you to
        /// rewrite; saving it unchanged or empty leaves the message alone
        content: Vec<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Remove one or more messages from the conversation
    Delete {
        /// Messages to remove: last, -1, -2, 3, or an m_… id. Each refers to the
        /// conversation as it was before any are removed. A message among a
        /// turn's tool calls removes that whole turn
        #[arg(required = true, allow_negative_numbers = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
        msg_refs: Vec<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },
}

#[derive(Args, Debug)]
pub(crate) struct MarkOptions {
    /// Reply reference (last, -1, 3, or a message id, compacted ones
    /// included); defaults to the latest reply
    #[arg(allow_negative_numbers = true, value_parser = message_ref, add = values(Completes::MessageRefs))]
    pub(crate) msg_ref: Option<String>,

    /// One-based attempt of the reply; defaults to the one shown
    #[arg(short, long)]
    pub(crate) attempt: Option<u64>,

    /// Words from the reply to mark instead of the whole reply
    #[arg(short, long)]
    pub(crate) phrase: Option<String>,

    /// Why, in your own words
    #[arg(short, long)]
    pub(crate) reason: Option<String>,

    /// A reason tag from your config: marks.like_tags for a like,
    /// marks.dislike_tags for a dislike; repeat for more
    #[arg(long = "tag", value_name = "TAG", add = values(Completes::MarkTags))]
    pub(crate) tags: Vec<String>,

    /// Output raw JSON
    #[arg(long)]
    pub(crate) json: bool,
}

#[derive(Subcommand, Debug)]
pub(crate) enum SegmentsCommand {
    /// Show the messages stored in a segment
    Show {
        #[arg(add = values(Completes::Segments))]
        index: u32,
    },

    /// Show which thread and segment hold each message, given the message ids
    /// that chat log search results show
    Find {
        #[arg(required = true, value_name = "MSG_ID")]
        msg_ids: Vec<String>,
    },

    /// Exclude a segment from search, so the character won't find it when it
    /// searches past conversations
    Exclude {
        #[arg(add = values(Completes::Segments))]
        index: u32,
    },

    /// Include an excluded segment in search again
    Include {
        #[arg(add = values(Completes::Segments))]
        index: u32,
    },

    /// Set a segment label, omit LABEL to clear it, or have a model write one with --auto
    Label {
        #[arg(add = values(Completes::Segments))]
        index: u32,
        #[arg(conflicts_with = "auto")]
        label: Option<String>,
        /// Ask a model to label the segment; one that already has a label is left alone
        #[arg(long)]
        auto: bool,
        /// With --auto, write a new label over the one the segment has
        #[arg(long, requires = "auto")]
        replace: bool,
        /// With --auto, the model to ask instead of the chat model
        #[arg(long, requires = "auto", add = values(Completes::Models))]
        model: Option<String>,
    },

    /// Set a segment note, or omit NOTE to clear it
    Note {
        #[arg(add = values(Completes::Segments))]
        index: u32,
        note: Option<String>,
    },
}

/// What the hidden `--background` takes. Wakes are the only background task,
/// so `all` and `wake` mean the same as `--wake`.
#[derive(ValueEnum, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BackgroundTarget {
    All,
    Wake,
}

impl BackgroundTarget {
    pub(crate) fn as_protocol_target(self) -> BackgroundModelTarget {
        match self {
            Self::All => BackgroundModelTarget::All,
            Self::Wake => BackgroundModelTarget::Wake,
        }
    }
}

/// Message roles accepted by `shore log --role`.
#[derive(ValueEnum, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LogRole {
    User,
    Assistant,
    /// Alias for `assistant`
    Character,
    System,
}

impl LogRole {
    pub(crate) fn as_protocol_role(self) -> Role {
        match self {
            Self::User => Role::User,
            Self::Assistant | Self::Character => Role::Assistant,
            Self::System => Role::System,
        }
    }
}

/// Dimension `shore usage by` groups spend along
#[derive(ValueEnum, Clone, Copy, Debug, PartialEq, Eq)]
#[value(rename_all = "kebab-case")]
pub(crate) enum UsageDimension {
    Model,
    Provider,
    CallType,
    Kind,
    ApiKey,
    CostSource,
    Trigger,
}

impl UsageDimension {
    fn wire(self) -> shore_common::protocol::operations::UsageDimension {
        use shore_common::protocol::operations::UsageDimension as CanonicalDimension;
        match self {
            Self::Model => CanonicalDimension::Model,
            Self::Provider => CanonicalDimension::Provider,
            Self::CallType => CanonicalDimension::CallType,
            Self::Kind => CanonicalDimension::Kind,
            Self::ApiKey => CanonicalDimension::ApiKey,
            Self::CostSource => CanonicalDimension::CostSource,
            Self::Trigger => CanonicalDimension::Trigger,
        }
    }
}

#[derive(Subcommand, Debug)]
pub(crate) enum UsageCommand {
    /// Split spending by model, provider, call-type (what each call was for),
    /// kind, api-key, cost-source or trigger
    By {
        /// What to group by
        #[arg(value_enum)]
        dimension: UsageDimension,
    },

    /// Budget meters, what they cover, and when they reset
    Budgets,

    /// Cache health and coverage for the selected period
    Cache,

    /// Every cache anomaly in the period, with when and which model
    Anomalies,

    /// Provider rate limits as of each provider's last response
    Limits,

    /// Write every recorded call to stdout as CSV (or TSV with --tsv)
    Export {
        /// Use tab separators instead of commas
        #[arg(long)]
        tsv: bool,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum TraceCommand {
    /// Raw model call payloads. Bare lists recent calls; pass an id to dump
    /// that call's full request and response
    Calls {
        /// Call id to dump (from the bare listing)
        #[arg(add = values(Completes::Calls))]
        id: Option<i64>,

        /// Number of calls to list
        #[arg(short = 'n', long = "count", default_value = "20")]
        count: u32,

        /// Only calls made for this, such as message, wake or subagent; with an
        /// id, show that call only if it was made for this
        #[arg(long, add = values(Completes::CallTypes))]
        call_type: Option<String>,

        /// Also show what changed since the previous call
        #[arg(long, requires = "id")]
        diff: bool,

        /// Compare against this call id instead of the previous one
        #[arg(long, requires = "diff", value_name = "ID", add = values(Completes::Calls))]
        against: Option<i64>,

        /// Show the raw HTTP request and response bodies in full, untruncated
        #[arg(long, requires = "id")]
        wire: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// The wake transcript: what each wake thought, the tools it called
    /// and their results, and the model that served it
    Wakes {
        /// Number of entries to show
        #[arg(short = 'n', long = "count", default_value = "20")]
        count: u32,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// The wake timeline: woken, dormant, user back, timeout
    Events {
        /// Number of events to show
        #[arg(short = 'n', long = "count", default_value = "20")]
        count: u32,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Errors since the daemon started, and each time a provider moved on from
    /// a key to another. A daemon restart clears them
    Errors {
        /// Number of entries to show
        #[arg(short = 'n', long = "count", default_value = "20")]
        count: u32,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Stored subagent runs: the tools each `ask_<name>` call used and what came
    /// back. Bare lists recent runs; give a run's id to show that one
    Subagent {
        /// A run's id, as the listing shows it
        #[arg(add = values(Completes::SubagentRuns))]
        id: Option<String>,

        /// Number of runs to list
        #[arg(short = 'n', long = "count", default_value = "20")]
        count: u32,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },
}

#[derive(Args, Debug, Clone, Default)]
pub(crate) struct ModelTarget {
    /// The chat model (the default)
    #[arg(long)]
    pub(crate) chat: bool,

    /// The model wakes run on
    #[arg(long, conflicts_with_all = ["chat", "background"])]
    pub(crate) wake: bool,

    /// The old spelling of --wake
    #[arg(
        long,
        hide = true,
        value_enum,
        num_args = 0..=1,
        require_equals = true,
        default_missing_value = "all",
        conflicts_with = "chat"
    )]
    pub(crate) background: Option<BackgroundTarget>,

    /// Subagents: bare means all of them, `--subagent=<name>` one
    #[arg(
        long,
        num_args = 0..=1,
        require_equals = true,
        default_missing_value = "all",
        conflicts_with_all = ["chat", "wake", "background"],
        add = values(Completes::Subagents)
    )]
    pub(crate) subagent: Option<String>,
}

impl ModelTarget {
    pub(crate) fn wakes(&self) -> Option<BackgroundTarget> {
        if self.wake {
            Some(BackgroundTarget::Wake)
        } else {
            self.background
        }
    }

    pub(crate) fn is_bare(&self) -> bool {
        !self.chat && self.wakes().is_none() && self.subagent.is_none()
    }

    pub(crate) fn operation_args(&self) -> ModelInfoArgs {
        ModelInfoArgs {
            name: None,
            background_task: self.wakes().map(BackgroundTarget::as_protocol_target),
            subagent: self.subagent.clone(),
        }
    }
}

#[derive(Subcommand, Debug)]
pub(crate) enum ModelCommand {
    /// Switch the model something runs on
    ///
    /// Bare, it sets the character's chat model, which threads without a model
    /// of their own use. With --thread (or SHORE_THREAD) it gives just that
    /// thread its own model. --wake and --subagent set the model those run on,
    /// in the config file, for every character.
    ///
    ///   shore model use opus
    ///   shore model use openrouter:glm-5 --wake
    #[command(verbatim_doc_comment)]
    Use {
        /// Model name or provider:model_id
        #[arg(add = values(Completes::Models))]
        name: String,

        #[command(flatten)]
        target: ModelTarget,
    },

    /// Describe a model: its provider, SDK, limits, and where the choice comes from
    ///
    /// Bare, the chat model in use. With --wake or --subagent, the model that
    /// runs those.
    ///
    ///   shore model info --wake
    #[command(verbatim_doc_comment)]
    Info {
        /// Model to describe; omit for the one in use
        #[arg(add = values(Completes::Models))]
        name: Option<String>,

        #[command(flatten)]
        target: ModelTarget,
    },

    /// Show or change a model's saved settings, such as temperature
    ///
    /// Bare, it lists every role with settings of its own. With a key and a
    /// value it saves that setting; --reset with a key clears it. --wake and
    /// --subagent change only those, not chat. With --thread (or SHORE_THREAD),
    /// reasoning_effort is saved for just that thread, and --reset clears it.
    ///
    ///   shore model setting temperature 0.8
    ///   shore model setting reasoning_effort low --wake
    ///
    /// Keys: temperature, top_p, reasoning_effort, reasoning_budget_tokens,
    /// max_output_tokens, cache_ttl, cache_keepalive (time between cache
    /// pings, or off), cache_keepalive_pings, sdk, reasoning_replay,
    /// max_tool_rounds and supports_images, and for their providers
    /// openrouter_routing, gemini_thinking_mode and zai_clear_reasoning.
    #[command(verbatim_doc_comment)]
    Setting {
        /// Setting key (temperature, top_p, reasoning_effort, sdk, ...)
        #[arg(add = values(Completes::SettingKeys))]
        key: Option<String>,

        /// Value to save; true/false for booleans, off/none to stop reasoning
        #[arg(add = values(Completes::SettingValues))]
        value: Option<String>,

        /// Save it for every character, not just this one
        #[arg(long)]
        global: bool,

        /// Clear the saved value for the named key
        #[arg(long)]
        reset: bool,

        #[command(flatten)]
        target: ModelTarget,

        /// Tune a named model without switching to it
        #[arg(long, conflicts_with_all = ["chat", "wake", "background", "subagent"], add = values(Completes::Models))]
        model: Option<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Mark a model as a favorite, for every character, so it sorts to the top
    /// of every list
    ///
    /// A favorite stays listed even when discovery.ignore would hide it.
    Fav {
        /// Model name or provider:model_id
        #[arg(add = values(Completes::Models))]
        name: String,
    },

    /// Drop a model's favorite mark
    Unfav {
        /// Model name or provider:model_id
        #[arg(add = values(Completes::FavoriteModels))]
        name: String,
    },

    /// Drop a model choice, so it goes back to the one it would otherwise use
    ///
    /// Bare, it clears the character's chat model, so chat.model or the first
    /// configured model is used. With --thread (or SHORE_THREAD) it clears that
    /// thread's own model, so the thread uses the character's. --wake clears
    /// the model wakes run on, and bare --subagent every subagent's.
    Reset {
        #[command(flatten)]
        target: ModelTarget,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum CharacterCommand {
    /// Switch to another character
    Use {
        /// Character name
        #[arg(add = values(Completes::Characters))]
        name: String,
    },

    /// Describe the active character
    Info,

    /// Create a new character
    New {
        /// Character name
        name: String,
    },

    /// Delete a character for good: its workspace, config, threads, data and
    /// usage history. Pass --export to save a copy first
    Delete {
        /// Character name
        #[arg(add = values(Completes::Characters))]
        name: String,

        /// Export the character to this file before deleting it
        #[arg(long = "export", alias = "archive", value_name = "FILE")]
        archive: Option<PathBuf>,

        /// Delete without the confirmation prompt
        #[arg(short = 'y', long)]
        yes: bool,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum ThreadCommand {
    /// Talk in another thread
    Use {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Start a new, empty thread
    New {
        /// Thread id: letters, digits, dot, dash or underscore
        name: String,

        /// Human-readable label
        #[arg(long)]
        label: Option<String>,

        /// What the thread is for, in a line or two; the character sees it in this thread's prompt
        #[arg(long)]
        purpose: Option<String>,

        /// A prompt file for this thread: a workspace path or [[link]], or a command starting with !, whose output is kept instead; repeat for more
        #[arg(long = "file", alias = "pin", value_name = "FILE", add = values(Completes::WorkspaceFiles))]
        pins: Vec<String>,

        /// Chat model for this thread alone
        #[arg(long, add = values(Completes::Models))]
        model: Option<String>,

        /// Compact at the compaction limits, as home does, not only when the context fills up (see `shore thread compaction`)
        #[arg(long)]
        compaction: bool,
    },

    /// Set or clear a thread's label
    Label {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// New label; omit to clear it
        label: Option<String>,
    },

    /// Set or clear what a thread is for. The character sees it in that thread's prompt
    Purpose {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// A line or two; omit to clear it
        purpose: Option<String>,
    },

    /// Set a thread's prompt files: workspace files, and commands whose output is kept
    #[command(alias = "pins")]
    Files {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// Paths in the workspace, [[links]] like [[notes]] or [[lighthouse/]], or commands starting with !, like '!git log --oneline -5'; give none to clear the list
        #[arg(value_name = "FILE", add = values(Completes::WorkspaceFiles))]
        pins: Vec<String>,
    },

    /// Show the system prompt a thread's next message sends, part by part, and what each of its prompt files shows
    Prompt {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// Read its prompt files and run its commands again first; the next message then misses the prompt cache
        #[arg(long)]
        refresh: bool,
    },

    /// Lock a thread's label, purpose and prompt files, so only you change them. The character can still edit the files themselves
    Lock {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Unlock a thread, so the character can change its label, purpose and prompt files again
    Unlock {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Put a thread on hold: the character no longer sees it, and no wake runs in it. Writing in it resumes it
    Hold {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Resume a thread on hold, so the character sees it again
    Resume {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Choose when a thread compacts
    ///
    /// `on` compacts at the [compaction] limits, as the home thread does. `off`
    /// compacts only when the thread nearly fills the model's context. `shore
    /// compact` compacts now either way.
    Compaction {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// on or off
        #[arg(value_parser = ["on", "off"])]
        mode: String,
    },

    /// Move a thread to another place in the list, or into or out of a folder. The home thread stays at the top
    Move {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// Folder to put it in
        #[arg(long, conflicts_with = "no_folder", add = values(Completes::Folders))]
        folder: Option<String>,

        /// Take it out of its folder
        #[arg(long)]
        no_folder: bool,

        /// Thread to place it above; omit for the end of the list
        #[arg(long, add = values(Completes::Threads))]
        before: Option<String>,
    },

    /// Choose how threads outside folders are listed: by last activity, or in the order you put them
    Sort {
        #[arg(value_parser = ["activity", "manual"])]
        mode: String,
    },

    /// Named groups of threads
    #[command(subcommand)]
    Folder(ThreadFolderCommand),

    /// Give a thread its own chat model, or clear it so the thread uses the character's
    #[command(hide = true)]
    Model {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,

        /// Model as provider:model_id; omit to clear it
        #[arg(add = values(Completes::Models))]
        model: Option<String>,
    },

    /// Make a thread home. This is where a wake runs when its trigger names no thread
    Home {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Archive a thread: it stays listed, to read or unarchive, and the character can still search its messages
    Archive {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Bring an archived thread back, to write in again
    Unarchive {
        /// Thread id
        #[arg(add = values(Completes::Threads))]
        name: String,
    },

    /// Fork a thread: the new one starts with a copy of its conversation
    ///
    /// After that the two are separate: a change in one leaves the other alone.
    Fork {
        /// Thread id for the new thread: letters, digits, dot, dash or underscore
        name: String,

        /// Thread to copy from; defaults to the one you are talking in
        #[arg(long, add = values(Completes::Threads))]
        from: Option<String>,

        /// Copy only the last N of your turns, with their whole tool exchanges.
        /// Omit to copy the complete active context
        #[arg(long)]
        turns: Option<u32>,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum ThreadFolderCommand {
    /// Make a folder. It starts empty, at the end of the list
    New {
        /// Folder name
        name: String,
    },

    /// Rename a folder
    Rename {
        /// Folder name
        #[arg(add = values(Completes::Folders))]
        name: String,

        /// New name
        to: String,
    },

    /// Delete a folder. Its threads go back to the list outside folders; none is archived
    Delete {
        /// Folder name
        #[arg(add = values(Completes::Folders))]
        name: String,
    },

    /// Move a folder to another place among the folders
    Move {
        /// Folder name
        #[arg(add = values(Completes::Folders))]
        name: String,

        /// Folder to place it above; omit for the end
        #[arg(long, add = values(Completes::Folders))]
        before: Option<String>,
    },

    /// Choose how a folder lists its threads: by last activity, or in the order you put them
    Sort {
        /// Folder name
        #[arg(add = values(Completes::Folders))]
        name: String,

        #[arg(value_parser = ["activity", "manual"])]
        mode: String,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum ProviderCommand {
    /// List one provider's models
    Models {
        /// Provider name, such as openrouter or anthropic
        #[arg(add = values(Completes::Providers))]
        name: String,

        /// Include hidden discovered models in the main list
        #[arg(long)]
        all: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Fetch a provider's model list again
    Refresh {
        /// Provider name; omit it for every provider that finds its models
        /// itself
        #[arg(add = values(Completes::Providers))]
        name: Option<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Add a provider; bare, lists the providers shore knows
    ///
    /// A known provider needs only its name, then asks for its key. A
    /// provider of your own needs --sdk and --base-url.
    Add(ProviderAddArgs),

    #[command(external_subcommand)]
    Named(Vec<String>),
}

#[derive(clap::Args, Debug, Clone, Default)]
pub(crate) struct KeySourceArgs {
    /// Read the key from standard input, e.g. piped from a password manager
    #[arg(long, conflicts_with = "env")]
    pub(crate) stdin: bool,

    /// Use the key in this environment variable on the daemon's host instead
    #[arg(long, value_name = "VAR")]
    pub(crate) env: Option<String>,

    /// Save the key without asking the provider whether it works
    #[arg(long)]
    pub(crate) no_check: bool,
}

#[derive(clap::Args, Debug, Clone)]
pub(crate) struct ProviderAddArgs {
    /// A known provider such as openrouter, or a name of your own
    #[arg(add = values(Completes::ProviderPresets))]
    pub(crate) name: Option<String>,

    /// SDK for a provider of your own: openai suits most OpenAI-compatible servers
    #[arg(long, add = values(Completes::Sdks))]
    pub(crate) sdk: Option<String>,

    /// Endpoint for a provider of your own, e.g. http://localhost:11434/v1
    #[arg(long)]
    pub(crate) base_url: Option<String>,

    /// The endpoint takes no API key
    #[arg(long, conflicts_with_all = ["env", "stdin", "no_key"])]
    pub(crate) no_auth: bool,

    /// Don't discover the provider's models
    #[arg(long)]
    pub(crate) no_discover: bool,

    /// Add the provider without asking for a key
    #[arg(long, conflicts_with_all = ["env", "stdin"])]
    pub(crate) no_key: bool,

    #[command(flatten)]
    pub(crate) key: KeySourceArgs,

    /// Output raw JSON
    #[arg(long)]
    pub(crate) json: bool,
}

#[derive(Parser, Debug)]
#[command(
    name = "shore provider <name>",
    about = "Show or change one provider",
    disable_help_subcommand = true
)]
pub(crate) struct ProviderTarget {
    #[command(subcommand)]
    pub(crate) action: Option<ProviderAction>,

    /// Output raw JSON
    #[arg(long, global = true)]
    pub(crate) json: bool,
}

#[derive(Subcommand, Debug)]
pub(crate) enum ProviderAction {
    /// Change a setting: base-url, sdk, discover, ignore-models, subscription,
    /// no-auth, or a default for its models such as max-output-tokens
    Set {
        #[arg(add = values(Completes::ProviderSettings))]
        setting: String,
        #[arg(required = true, num_args = 1.., add = values(Completes::ProviderSettingValues))]
        value: Vec<String>,
    },
    /// Return a setting to its default
    Unset {
        #[arg(add = values(Completes::ProviderSettings))]
        setting: String,
    },
    /// Turn the provider on
    Enable,
    /// Turn the provider off without removing it
    Disable,
    /// Remove the provider with its keys and their limits
    Remove {
        /// Don't ask first
        #[arg(long, short)]
        yes: bool,
    },
    /// List its keys or logins, or add, test, rename, reorder, disable or remove one
    Auth(AuthArgs),
    /// Use only this key or login, or --auto to go back to choosing
    Use {
        #[arg(add = values(Completes::Credentials))]
        credential: Option<String>,
        #[arg(long, conflicts_with = "credential")]
        auto: bool,
    },
    /// Cap what one key may spend, or how much of its windows one login may use
    Limit {
        #[arg(add = values(Completes::Credentials))]
        credential: String,
        /// A key's spending: 20/month, 5/day, or off
        #[arg(long, value_name = "USD[/PERIOD]", conflicts_with_all = ["session", "weekly"], add = values(Completes::LimitOff))]
        spend: Option<String>,
        /// A login's share of its 5-hour window: 80%, or off for the default
        #[arg(long, value_name = "PERCENT", add = values(Completes::LimitOff))]
        session: Option<String>,
        /// A login's share of its weekly window: 50%, or off for the default
        #[arg(long, value_name = "PERCENT", add = values(Completes::LimitOff))]
        weekly: Option<String>,
    },
    /// List the provider's models
    Models {
        /// Include hidden models
        #[arg(long)]
        all: bool,
    },
    /// Fetch its model list again
    Refresh,
}

#[derive(clap::Args, Debug)]
pub(crate) struct AuthArgs {
    /// The key or login to act on, by name; a login also goes by its email
    #[arg(add = values(Completes::Credentials))]
    pub(crate) credential: Option<String>,

    /// Add a key named NAME (default, then key2, ...), asked for without echoing,
    /// or a login named NAME, signed in through a link. A login left unnamed goes
    /// by its email
    #[arg(long, num_args = 0..=1, default_missing_value = "", value_name = "NAME", conflicts_with = "credential")]
    pub(crate) add: Option<String>,

    /// Sign the login in again, through a link you open wherever you are
    #[arg(long, requires = "credential")]
    pub(crate) login: bool,

    #[command(flatten)]
    pub(crate) key: KeySourceArgs,

    /// Ask the provider whether the key or login works
    #[arg(long, requires = "credential")]
    pub(crate) test: bool,

    /// Replace the stored key with a new one; asks for it without echoing
    #[arg(long, requires = "credential")]
    pub(crate) replace: bool,

    /// Stop using the key or login without removing it
    #[arg(long, requires = "credential", conflicts_with = "enable")]
    pub(crate) disable: bool,

    /// Use the key or login again
    #[arg(long, requires = "credential")]
    pub(crate) enable: bool,

    /// Give the key or login a new name
    #[arg(long, requires = "credential", value_name = "NEW")]
    pub(crate) rename: Option<String>,

    /// Remove the key and its stored value, or the login and its saved sign-in
    #[arg(long, requires = "credential")]
    pub(crate) remove: bool,

    /// Try keys in this order, e.g. --order work,personal
    #[arg(long, value_delimiter = ',', value_name = "NAMES", conflicts_with_all = ["credential", "add"], add = values(Completes::Credentials))]
    pub(crate) order: Vec<String>,

    /// Don't ask before removing
    #[arg(long, short)]
    pub(crate) yes: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum KeyInput {
    Prompt,
    Stdin,
    Env(String),
}

#[derive(Debug, Clone)]
pub(crate) struct KeyRequest {
    pub(crate) provider: String,
    pub(crate) name: Option<String>,
    pub(crate) replace: Option<String>,
    pub(crate) input: KeyInput,
    pub(crate) no_check: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct SignInRequest {
    pub(crate) provider: String,
    pub(crate) credential: Option<String>,
    pub(crate) add: bool,
}

impl SignInRequest {
    pub(crate) fn args(&self) -> serde_json::Value {
        let mut args = serde_json::Map::new();
        _ = args.insert("provider".to_owned(), self.provider.clone().into());
        if let Some(credential) = self.credential.as_deref().filter(|name| !name.is_empty()) {
            _ = args.insert("credential".to_owned(), credential.into());
        }
        if self.add {
            _ = args.insert("add".to_owned(), true.into());
        }
        serde_json::Value::Object(args)
    }
}

impl KeyRequest {
    pub(crate) fn asks_for_a_key(&self) -> bool {
        self.replace.is_none() && self.input == KeyInput::Prompt
    }

    pub(crate) fn sign_in(&self) -> SignInRequest {
        SignInRequest {
            provider: self.provider.clone(),
            credential: self.name.clone(),
            add: true,
        }
    }

    pub(crate) fn operation(&self, secret: Option<&str>) -> (&'static str, serde_json::Value) {
        let mut args = serde_json::Map::new();
        _ = args.insert("provider".to_owned(), self.provider.clone().into());
        if self.no_check {
            _ = args.insert("no_check".to_owned(), true.into());
        }
        if let Some(value) = secret {
            _ = args.insert("secret".to_owned(), value.into());
        }
        if let Some(credential) = &self.replace {
            _ = args.insert("credential".to_owned(), credential.clone().into());
            return ("update_credential", serde_json::Value::Object(args));
        }
        if let Some(name) = self.name.as_deref().filter(|name| !name.is_empty()) {
            _ = args.insert("name".to_owned(), name.into());
        }
        if let KeyInput::Env(var) = &self.input {
            _ = args.insert("env".to_owned(), var.clone().into());
        }
        ("add_credential", serde_json::Value::Object(args))
    }
}

#[derive(Debug, Clone)]
pub(crate) enum ProviderPlan {
    Op {
        name: &'static str,
        args: serde_json::Value,
    },
    Confirm {
        prompt: String,
        yes: bool,
        name: &'static str,
        args: serde_json::Value,
    },
    Key(KeyRequest),
    SignIn(SignInRequest),
    Add {
        args: serde_json::Value,
        key: Option<KeyRequest>,
    },
}

fn key_input(key: &KeySourceArgs) -> KeyInput {
    match (&key.env, key.stdin) {
        (Some(var), _) => KeyInput::Env(var.clone()),
        (None, true) => KeyInput::Stdin,
        (None, false) => KeyInput::Prompt,
    }
}

fn spend_limit(raw: &str) -> Result<serde_json::Value, String> {
    let trimmed = raw.trim().trim_start_matches('$');
    if matches!(trimmed, "off" | "none" | "0") {
        return Ok(serde_json::json!({ "cost_usd": null }));
    }
    let (amount, every) = trimmed.split_once('/').unwrap_or((trimmed, ""));
    let cost: f64 = amount.trim().parse().map_err(|_| {
        format!(
            "--spend takes an amount in dollars and a period, like 20/month, or off; got {raw:?}"
        )
    })?;
    let period = match every.trim() {
        "" => None,
        "h" | "hour" | "hourly" => Some("hour"),
        "d" | "day" | "daily" => Some("day"),
        "w" | "wk" | "week" | "weekly" => Some("week"),
        "m" | "mo" | "month" | "monthly" => Some("month"),
        other => {
            return Err(format!(
                "--spend periods are hour, day, week or month; got {other:?}"
            ));
        }
    };
    Ok(period.map_or_else(
        || serde_json::json!({ "cost_usd": cost }),
        |window| serde_json::json!({ "cost_usd": cost, "period": window }),
    ))
}

#[expect(
    clippy::float_arithmetic,
    reason = "a window limit is typed as a percentage and sent as a fraction"
)]
fn window_limit(flag: &str, raw: &str) -> Result<serde_json::Value, String> {
    let trimmed = raw.trim();
    if matches!(trimmed, "off" | "none" | "default") {
        return Ok(serde_json::Value::Null);
    }
    let percent: f64 = trimmed
        .trim_end_matches('%')
        .trim()
        .parse()
        .map_err(|_| format!("--{flag} takes a percentage like 80%, or off; got {raw:?}"))?;
    if !(percent > 0.0 && percent <= 100.0) {
        return Err(format!(
            "--{flag} takes a percentage above 0 and at most 100, or off; got {raw:?}"
        ));
    }
    Ok((percent / 100.0).into())
}

fn window_limits(session: Option<&str>, weekly: Option<&str>) -> Result<serde_json::Value, String> {
    let mut windows = Vec::new();
    if let Some(raw) = session {
        windows.push(
            serde_json::json!({ "window": "session", "limit": window_limit("session", raw)? }),
        );
    }
    if let Some(raw) = weekly {
        windows
            .push(serde_json::json!({ "window": "weekly", "limit": window_limit("weekly", raw)? }));
    }
    Ok(serde_json::json!({ "windows": windows }))
}

fn provider_setting(
    provider: &str,
    setting: &str,
    given: Option<String>,
) -> Result<serde_json::Value, String> {
    let key = setting.trim().replace('-', "_");
    let Some(value) = given else {
        return Ok(serde_json::json!({ "provider": provider, "setting": key, "value": null }));
    };
    Ok(match key.as_str() {
        "base_url" | "sdk" => serde_json::json!({ "provider": provider, key: value }),
        "discover" | "subscription" | "no_auth" | "enabled" => {
            let on = match value.trim().to_ascii_lowercase().as_str() {
                "true" | "on" | "yes" | "1" => true,
                "false" | "off" | "no" | "0" => false,
                other => return Err(format!("{setting} is on or off; got {other:?}")),
            };
            serde_json::json!({ "provider": provider, key: on })
        }
        "ignore_models" => serde_json::json!({
            "provider": provider,
            "ignore_models": value.split(',').map(|p| p.trim().to_owned()).filter(|p| !p.is_empty()).collect::<Vec<_>>(),
        }),
        _ => serde_json::json!({ "provider": provider, "setting": key, "value": value }),
    })
}

pub(crate) fn provider_target(rest: &[String]) -> Result<(String, ProviderTarget), clap::Error> {
    let name = rest.first().cloned().unwrap_or_default();
    let target = ProviderTarget::try_parse_from(
        std::iter::once(format!("shore provider {name}")).chain(rest.iter().skip(1).cloned()),
    )?;
    Ok((name, target))
}

pub(crate) fn provider_plan(command: &ProviderCommand) -> Result<ProviderPlan, String> {
    let op = |name: &'static str, args: serde_json::Value| Ok(ProviderPlan::Op { name, args });
    match command {
        ProviderCommand::Models { name, all, .. } => op(
            "list_provider_models",
            serde_json::json!({ "provider": name, "include_hidden": all }),
        ),
        ProviderCommand::Refresh {
            name: Some(name), ..
        } => op(
            "refresh_provider_models",
            serde_json::json!({ "provider": name }),
        ),
        ProviderCommand::Refresh { name: None, .. } => {
            op("refresh_all_provider_models", serde_json::json!({}))
        }
        ProviderCommand::Add(ProviderAddArgs { name: None, .. }) => {
            op("provider_presets", serde_json::json!({}))
        }
        ProviderCommand::Add(
            add @ ProviderAddArgs {
                name: Some(name), ..
            },
        ) => {
            let mut args = serde_json::Map::new();
            _ = args.insert("name".to_owned(), name.clone().into());
            if let Some(sdk) = &add.sdk {
                _ = args.insert("sdk".to_owned(), sdk.clone().into());
            }
            if let Some(base_url) = &add.base_url {
                _ = args.insert("base_url".to_owned(), base_url.clone().into());
            }
            if add.no_auth {
                _ = args.insert("no_auth".to_owned(), true.into());
            }
            if add.no_discover {
                _ = args.insert("discover".to_owned(), false.into());
            }
            let key = (!add.no_auth
                && !add.no_key
                && add.sdk.as_deref() != Some("claude_agent")
                && name != "claude_agent")
                .then(|| KeyRequest {
                    provider: name.clone(),
                    name: None,
                    replace: None,
                    input: key_input(&add.key),
                    no_check: add.key.no_check,
                });
            Ok(ProviderPlan::Add {
                args: serde_json::Value::Object(args),
                key,
            })
        }
        ProviderCommand::Named(rest) => {
            let (provider, target) = provider_target(rest).map_err(|error| error.to_string())?;
            named_plan(&provider, target.action)
        }
    }
}

fn named_plan(provider: &str, action: Option<ProviderAction>) -> Result<ProviderPlan, String> {
    let op = |name: &'static str, args: serde_json::Value| Ok(ProviderPlan::Op { name, args });
    let one = serde_json::json!({ "provider": provider });
    match action {
        None => op("provider_detail", one),
        Some(ProviderAction::Models { all }) => op(
            "list_provider_models",
            serde_json::json!({ "provider": provider, "include_hidden": all }),
        ),
        Some(ProviderAction::Refresh) => op("refresh_provider_models", one),
        Some(ProviderAction::Enable) => op(
            "update_provider",
            serde_json::json!({ "provider": provider, "enabled": true }),
        ),
        Some(ProviderAction::Disable) => op(
            "update_provider",
            serde_json::json!({ "provider": provider, "enabled": false }),
        ),
        Some(ProviderAction::Set { setting, value }) => op(
            "update_provider",
            provider_setting(provider, &setting, Some(value.join(" ")))?,
        ),
        Some(ProviderAction::Unset { setting }) => op(
            "update_provider",
            provider_setting(provider, &setting, None)?,
        ),
        Some(ProviderAction::Remove { yes }) => Ok(ProviderPlan::Confirm {
            prompt: format!("Remove provider {provider}, its stored keys and their limits?"),
            yes,
            name: "remove_provider",
            args: one,
        }),
        Some(ProviderAction::Use { credential, auto }) => match (credential, auto) {
            (Some(key), false) => op(
                "select_credential",
                serde_json::json!({ "provider": provider, "credential": key }),
            ),
            (None, true) => op(
                "select_credential",
                serde_json::json!({ "provider": provider, "credential": null }),
            ),
            _ => Err(format!(
                "name the key or login to use, or --auto: `shore provider {provider} use <name>`"
            )),
        },
        Some(ProviderAction::Limit {
            credential,
            spend,
            session,
            weekly,
        }) => {
            let mut args = match (&spend, &session, &weekly) {
                (Some(amount), _, _) => spend_limit(amount)?,
                (None, None, None) => {
                    return Err(
                        "say what to limit: --spend for a key, --session or --weekly for a login"
                            .to_owned(),
                    );
                }
                (None, _, _) => window_limits(session.as_deref(), weekly.as_deref())?,
            };
            if let Some(fields) = args.as_object_mut() {
                _ = fields.insert("provider".to_owned(), provider.into());
                _ = fields.insert("credential".to_owned(), credential.into());
            }
            op("set_credential_limit", args)
        }
        Some(ProviderAction::Auth(auth)) => auth_plan(provider, auth),
    }
}

fn auth_plan(provider: &str, auth: AuthArgs) -> Result<ProviderPlan, String> {
    let op = |name: &'static str, args: serde_json::Value| Ok(ProviderPlan::Op { name, args });
    if !auth.order.is_empty() {
        return op(
            "order_credentials",
            serde_json::json!({ "provider": provider, "order": auth.order }),
        );
    }
    let request = |name: Option<String>, replace: Option<String>| KeyRequest {
        provider: provider.to_owned(),
        name,
        replace,
        input: key_input(&auth.key),
        no_check: auth.key.no_check,
    };
    if let Some(name) = auth.add {
        return Ok(ProviderPlan::Key(request(Some(name), None)));
    }
    let Some(credential) = auth.credential else {
        if auth.key.env.is_some() || auth.key.stdin {
            return Ok(ProviderPlan::Key(request(None, None)));
        }
        return op(
            "provider_detail",
            serde_json::json!({ "provider": provider }),
        );
    };
    let chosen = [
        auth.test,
        auth.replace,
        auth.disable,
        auth.enable,
        auth.rename.is_some(),
        auth.remove,
        auth.login,
    ]
    .iter()
    .filter(|on| **on)
    .count();
    if chosen > 1 {
        return Err(
            "pick one of --test, --replace, --disable, --enable, --rename, --login and --remove"
                .to_owned(),
        );
    }
    if auth.login {
        return Ok(ProviderPlan::SignIn(SignInRequest {
            provider: provider.to_owned(),
            credential: Some(credential),
            add: false,
        }));
    }
    if auth.replace {
        if auth.key.env.is_some() {
            return Err("--replace takes the new key itself; to read one from the environment, remove this key and add it with --env".to_owned());
        }
        return Ok(ProviderPlan::Key(request(None, Some(credential))));
    }
    let both = serde_json::json!({ "provider": provider, "credential": credential });
    if auth.remove {
        return Ok(ProviderPlan::Confirm {
            prompt: format!("Remove {credential} from {provider}?"),
            yes: auth.yes,
            name: "remove_credential",
            args: both,
        });
    }
    if auth.disable || auth.enable {
        return op(
            "update_credential",
            serde_json::json!({ "provider": provider, "credential": credential, "enabled": auth.enable }),
        );
    }
    if let Some(rename) = auth.rename {
        return op(
            "update_credential",
            serde_json::json!({ "provider": provider, "credential": credential, "rename": rename }),
        );
    }
    op("test_credential", both)
}

#[derive(Subcommand, Debug)]
pub(crate) enum ConfigCommand {
    /// Read one setting, or a whole section, by dotted key.
    ///
    /// `shore config get chat.model`
    /// `shore config get compaction`
    #[command(verbatim_doc_comment)]
    Get {
        /// Dotted key, e.g. triggers.enabled, daemon.web.bind_addr, mcp.beets.command
        #[arg(add = values(Completes::ConfigSections))]
        key: String,

        /// Output raw JSON
        #[arg(long)]
        json: bool,

        /// Output as TOML (suitable for pasting into a config file)
        #[arg(long, conflicts_with = "json")]
        toml: bool,

        /// Include keys whose value matches the built-in default (shown dimmed)
        #[arg(long, short = 'a')]
        all: bool,
    },

    /// Write one setting to the config file and use it now.
    ///
    /// A value of the wrong type is refused. Keys under [daemon],
    /// [notifications] and [matrix] take effect after a daemon restart.
    ///
    /// `shore config set chat.model anthropic:claude-opus-4-5`
    /// `shore config set compaction.idle_after 2h`
    /// `shore config set tools.enabled bash,search`
    #[command(verbatim_doc_comment)]
    Set {
        /// Dotted key, e.g. triggers.enabled, compaction.idle_after
        #[arg(add = values(Completes::ConfigKeys))]
        key: String,

        /// New value. Lists take a comma-separated string
        #[arg(add = values(Completes::ConfigValues))]
        value: String,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// List every settable key and the type it takes. `shore config` shows
    /// the current values; this shows what `set` will accept.
    Keys {
        /// Only keys whose name contains this substring
        #[arg(add = values(Completes::ConfigSections))]
        filter: Option<String>,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Reload the config files, and after asking, start using prompt files
    /// that were edited since
    Reload {
        /// Use the edited prompt files without asking
        #[arg(short = 'y', long)]
        yes: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Show which tools are on, which subagent each belongs to, and config
    /// entries that name a tool that doesn't exist
    Tools {
        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// List every text Shore writes for a model: its name, whose wording is
    /// in use, and where it goes. With a name, show that text's wording, the
    /// values it is given, and Shore's own wording when yours replaces it.
    /// A text whose wording an update changed is marked, with the wording
    /// before, until --seen. Point a name at a file of your own under
    /// [texts] in config.toml.
    Texts {
        /// The text to show in full
        #[arg(add = values(Completes::Texts))]
        name: Option<String>,

        /// Mark Shore's changed wording as seen
        #[arg(long)]
        seen: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand, Debug)]
pub(crate) enum DebugCommand {
    /// Start a wake in the character's home thread now
    #[command(name = "wake-now", alias = "wake_now")]
    WakeNow,
    /// Make the character dormant: nothing wakes it until your next message
    #[command(name = "set-dormant", alias = "set_dormant")]
    SetDormant,
    /// Make the character awake again, so its triggers can wake it
    #[command(name = "set-awake", alias = "set_active")]
    SetActive,
    /// Send a cache keepalive ping now and say whether it read the cache
    #[command(name = "keepalive-ping", alias = "keepalive_ping_now")]
    KeepalivePingNow,
    /// Start this character's triggers and cache keepalive without sending a
    /// message
    #[command(name = "start-triggers", alias = "session_activate")]
    SessionActivate,

    /// Run one tool by hand and print what the model would get back.
    ///
    /// It runs for real: `bash` runs commands on the daemon's machine, and
    /// `ask_<subagent>` spends tokens.
    ///
    /// `shore debug tool bash "command=cat notes.md"`
    /// `shore debug tool search query=cache mode=hybrid`
    /// `shore debug tool ask_librarian query="what did we decide about TTLs"`
    #[command(name = "tool", verbatim_doc_comment)]
    Tool {
        /// A built-in tool, `ask_<subagent>`, or `mcp__<server>__<tool>`
        #[arg(add = values(Completes::Tools))]
        name: String,

        /// Arguments as key=value
        #[arg(value_parser = parse_key_value, add = values(Completes::ToolArguments))]
        args: Vec<(String, String)>,

        /// All the arguments as a JSON object, for nested values; key=value
        /// pairs override it
        #[arg(long, value_parser = parse_json_object)]
        input: Option<BTreeMap<String, serde_json::Value>>,

        /// Print the tool's description as the character sees it, instead of
        /// running it
        #[arg(long)]
        describe: bool,

        /// Also print the untruncated result and full nested tool output
        #[arg(long)]
        raw: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },

    /// Ask a subagent something directly, as the character would
    #[command(name = "subagent")]
    Subagent {
        /// Subagent name, without the `ask_` prefix
        #[arg(add = values(Completes::Subagents))]
        name: String,

        /// The query to send
        #[arg(required = true)]
        query: Vec<String>,

        /// Also print the untruncated result and full nested tool output
        #[arg(long)]
        raw: bool,

        /// Output raw JSON
        #[arg(long)]
        json: bool,
    },
}

fn parse_key_value(raw: &str) -> Result<(String, String), String> {
    match raw.split_once('=') {
        Some(("", _)) => Err(format!("'{raw}' has no argument name before the '='")),
        Some((key, value)) => Ok((key.to_owned(), value.to_owned())),
        None => Err(format!(
            "expected key=value, got '{raw}' — pass nested payloads with --input '{{...}}'"
        )),
    }
}

fn parse_json_object(raw: &str) -> Result<BTreeMap<String, serde_json::Value>, String> {
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("not valid JSON: {e}"))?;
    if value.is_object() {
        serde_json::from_value(value).map_err(|error| error.to_string())
    } else {
        Err("must be a JSON object, e.g. '{\"path\":\"notes.md\"}'".to_owned())
    }
}

const COMMAND_GROUPS: [(&str, &[&str]); 7] = [
    ("Conversation", &["msg", "log"]),
    ("Maintenance", &["compact", "segments", "export", "import"]),
    (
        "Configuration",
        &["character", "thread", "model", "provider", "config"],
    ),
    ("Inspection", &["status", "usage", "trace"]),
    ("Shell", &["completions"]),
    ("Signing in", &["sign-in", "devices"]),
    ("Advanced", &["debug"]),
];

fn first_line(about: &str) -> String {
    about.lines().next().unwrap_or("").trim().to_owned()
}

fn render_command_groups(base: &clap::Command) -> String {
    let width = COMMAND_GROUPS
        .iter()
        .flat_map(|(_, names)| names.iter())
        .map(|name| name.chars().count())
        .max()
        .unwrap_or(0);

    let mut out = String::new();
    for (heading, names) in COMMAND_GROUPS {
        out.push_str(heading);
        out.push_str(":\n");
        for name in names {
            let about = base
                .find_subcommand(name)
                .and_then(clap::Command::get_about)
                .map(ToString::to_string)
                .unwrap_or_default();
            out.push_str(&format!("  {name:width$}  {}\n", first_line(&about)));
        }
        out.push('\n');
    }
    out
}

pub(crate) fn grouped_command() -> clap::Command {
    use clap::CommandFactory;
    let base = Cli::command();
    let listing = render_command_groups(&base);

    let names: Vec<String> = base
        .get_subcommands()
        .map(|sub| sub.get_name().to_owned())
        .collect();

    let mut cmd = base;
    for name in &names {
        cmd = cmd.mut_subcommand(name.as_str(), |sub| sub.hide(true));
    }
    cmd.override_usage("shore [OPTIONS] [COMMAND]")
        .help_template(format!(
            "{{about-with-newline}}\n{{usage-heading}} {{usage}}\n\n{listing}{{all-args}}\n\n{GLOSSARY}"
        ))
}

const GLOSSARY: &str = "\
Words Shore uses:
  compact, segment  Compacting moves a thread's older turns out of the model's
                    context into a segment. You can still open a segment, and
                    the character can still search it.
  wake              A turn the character takes on its own, without a message
                    from you. Its triggers decide when.
  dormant           Not waking on its own. After a run of wakes without you, a
                    character goes dormant until you write again.
  prompt files      Files, and the output of commands, kept in a thread's
                    prompt.
  subagent          A separate model the character can hand a task to.";

fn parse_setting_value(_key: &str, raw: &str) -> serde_json::Value {
    serde_json::Value::String(raw.trim().to_owned())
}

pub(crate) fn alt_command_to_swp(
    selector: Option<&str>,
    msg_ref: Option<&str>,
) -> (&'static str, serde_json::Value) {
    use serde_json::json;

    let mut args = serde_json::Map::new();
    if let Some(reference) = msg_ref {
        let _ignored = args.insert("ref".into(), json!(reference));
    }

    match selector.unwrap_or("list") {
        "" | "list" => ("list_alternatives", serde_json::Value::Object(args)),
        chosen => {
            if let Ok(position) = chosen.parse::<u32>() {
                let _ignored = args.insert("position".into(), json!(position));
            } else {
                let _ignored = args.insert("direction".into(), json!(chosen));
            }
            ("alt", serde_json::Value::Object(args))
        }
    }
}

pub(crate) fn to_swp_command(
    cmd: &CliCommand,
    character: Option<&str>,
) -> Option<(&'static str, serde_json::Value)> {
    use serde_json::json;
    match cmd {
        CliCommand::Completions { .. }
        | CliCommand::Config {
            path: true,
            check: false,
            ..
        }
        | CliCommand::Config {
            subcommand: Some(ConfigCommand::Reload { .. }),
            ..
        } => None,

        CliCommand::Msg { command } => msg_to_swp(command),

        CliCommand::Character {
            subcommand: Some(CharacterCommand::Info),
            ..
        } => Some(("character_info", json!({ "name": "" }))),
        CliCommand::Character { info, .. } => {
            if *info {
                Some(("character_info", json!({ "name": "" })))
            } else {
                None
            }
        }

        CliCommand::Thread {
            subcommand: None, ..
        } => Some(("list_threads", json!({}))),
        CliCommand::Thread {
            subcommand: Some(subcommand),
            ..
        } => match subcommand {
            ThreadCommand::Use { name } => Some(("switch_thread", json!({ "name": name }))),
            ThreadCommand::New {
                name,
                label,
                purpose,
                pins,
                model,
                compaction,
            } => {
                let mut args = json!({
                    "name": name,
                    "label": label,
                    "model": model,
                    "compaction": compaction,
                });
                if let Some(map) = args.as_object_mut() {
                    if let Some(text) = purpose {
                        let _previous = map.insert("purpose".into(), json!(text));
                    }
                    if !pins.is_empty() {
                        let _previous = map.insert("pins".into(), json!(pins));
                    }
                }
                Some(("create_thread", args))
            }
            ThreadCommand::Label { name, label } => {
                Some(("thread_label", json!({ "name": name, "label": label })))
            }
            ThreadCommand::Purpose { name, purpose } => Some((
                "thread_purpose",
                json!({ "name": name, "purpose": purpose }),
            )),
            ThreadCommand::Files { name, pins } => {
                Some(("thread_pins", json!({ "name": name, "pins": pins })))
            }
            ThreadCommand::Prompt { name, refresh } => Some((
                if *refresh {
                    "thread_prompt_refresh"
                } else {
                    "thread_prompt"
                },
                json!({ "name": name }),
            )),
            ThreadCommand::Lock { name } => {
                Some(("thread_lock", json!({ "name": name, "locked": true })))
            }
            ThreadCommand::Unlock { name } => {
                Some(("thread_lock", json!({ "name": name, "locked": false })))
            }
            ThreadCommand::Hold { name } => {
                Some(("thread_hold", json!({ "name": name, "on_hold": true })))
            }
            ThreadCommand::Resume { name } => {
                Some(("thread_hold", json!({ "name": name, "on_hold": false })))
            }
            ThreadCommand::Compaction { name, mode } => Some((
                "thread_compaction",
                json!({ "name": name, "compaction": mode == "on" }),
            )),
            ThreadCommand::Move {
                name,
                folder,
                no_folder,
                before,
            } => {
                let target = if *no_folder {
                    Some("")
                } else {
                    folder.as_deref()
                };
                Some((
                    "thread_move",
                    json!({ "name": name, "folder": target, "before": before }),
                ))
            }
            ThreadCommand::Sort { mode } => {
                Some(("thread_sort", json!({ "by_activity": mode == "activity" })))
            }
            ThreadCommand::Folder(folder) => Some(match folder {
                ThreadFolderCommand::New { name } => {
                    ("thread_folder_create", json!({ "name": name }))
                }
                ThreadFolderCommand::Rename { name, to } => {
                    ("thread_folder_rename", json!({ "name": name, "to": to }))
                }
                ThreadFolderCommand::Delete { name } => {
                    ("thread_folder_delete", json!({ "name": name }))
                }
                ThreadFolderCommand::Move { name, before } => (
                    "thread_folder_move",
                    json!({ "name": name, "before": before }),
                ),
                ThreadFolderCommand::Sort { name, mode } => (
                    "thread_folder_sort",
                    json!({ "name": name, "by_activity": mode == "activity" }),
                ),
            }),
            ThreadCommand::Model { name, model } => {
                Some(("thread_model", json!({ "name": name, "model": model })))
            }
            ThreadCommand::Home { name } => Some(("thread_home", json!({ "name": name }))),
            ThreadCommand::Archive { name } => Some(("archive_thread", json!({ "name": name }))),
            ThreadCommand::Unarchive { name } => {
                Some(("unarchive_thread", json!({ "name": name })))
            }
            ThreadCommand::Fork { name, from, turns } => Some((
                "fork_thread",
                json!({ "name": name, "from": from, "turns": turns }),
            )),
        },

        CliCommand::Export { .. }
        | CliCommand::Import { .. }
        | CliCommand::SignIn { .. }
        | CliCommand::Devices { .. } => None,

        CliCommand::Log { .. } => log_to_swp(cmd),
        CliCommand::Trace { subcommand: None } => None,
        CliCommand::Trace { .. } => trace_to_swp(cmd),

        CliCommand::Status { .. } => operation_to_swp::<ReadStatus>(EmptyOperationArgs {}),
        CliCommand::Stop { .. } => operation_to_swp::<Halt>(HaltArgs { on: Some(true) }),
        CliCommand::Resume { .. } => operation_to_swp::<Halt>(HaltArgs { on: Some(false) }),
        CliCommand::Presence {
            on,
            off,
            clear,
            forget,
            ..
        } => operation_to_swp::<Presence>(PresenceArgs {
            on: on.clone(),
            off: off.clone(),
            clear: *clear,
            forget: forget.clone(),
        }),

        CliCommand::Debug { subcommand: None } => None,
        CliCommand::Debug {
            subcommand: Some(subcommand),
        } => match subcommand {
            DebugCommand::WakeNow => operation_to_swp::<StartWake>(EmptyOperationArgs {}),
            DebugCommand::SetDormant => operation_to_swp::<SetDormant>(EmptyOperationArgs {}),
            DebugCommand::SetActive => operation_to_swp::<SetActive>(EmptyOperationArgs {}),
            DebugCommand::KeepalivePingNow => {
                operation_to_swp::<PingKeepalive>(EmptyOperationArgs {})
            }
            DebugCommand::SessionActivate => {
                operation_to_swp::<ActivateSession>(EmptyOperationArgs {})
            }
            DebugCommand::Tool {
                name,
                args,
                input,
                raw,
                describe,
                ..
            } => operation_to_swp::<ExecuteTool>(RunToolArgs {
                tool: name.clone(),
                input: Some(input.clone().unwrap_or_default()),
                pairs: Some(args.iter().cloned().collect()),
                raw: Some(*raw),
                describe: Some(*describe),
            }),
            DebugCommand::Subagent {
                name, query, raw, ..
            } => operation_to_swp::<ExecuteTool>(RunToolArgs {
                tool: format!("ask_{name}"),
                input: Some(BTreeMap::from([(
                    "query".to_owned(),
                    json!(query.join(" ")),
                )])),
                pairs: Some(BTreeMap::new()),
                raw: Some(*raw),
                describe: None,
            }),
        },

        CliCommand::Model { .. } => model_to_swp(cmd),

        CliCommand::Provider { .. } => provider_to_swp(cmd),

        CliCommand::Compact { .. } => compact_to_swp(cmd),

        CliCommand::Segments { subcommand, .. } => {
            let at = |action, index: &u32, value: Option<&Option<String>>| SegmentsArgs {
                action: Some(action),
                index: Some(u64::from(*index)),
                value: value.cloned(),
                ..SegmentsArgs::default()
            };
            operation_to_swp::<InspectSegments>(match subcommand {
                None => SegmentsArgs {
                    action: Some(SegmentAction::List),
                    ..SegmentsArgs::default()
                },
                Some(SegmentsCommand::Find { msg_ids }) => SegmentsArgs {
                    action: Some(SegmentAction::Find),
                    msg_ids: Some(msg_ids.clone()),
                    ..SegmentsArgs::default()
                },
                Some(SegmentsCommand::Show { index }) => at(SegmentAction::Show, index, None),
                Some(SegmentsCommand::Exclude { index }) => at(SegmentAction::Exclude, index, None),
                Some(SegmentsCommand::Include { index }) => at(SegmentAction::Include, index, None),
                Some(SegmentsCommand::Label {
                    index,
                    auto: true,
                    replace,
                    model,
                    ..
                }) => SegmentsArgs {
                    auto: Some(true),
                    replace: replace.then_some(true),
                    model: model.clone(),
                    ..at(SegmentAction::Label, index, None)
                },
                Some(SegmentsCommand::Label { index, label, .. }) => {
                    at(SegmentAction::Label, index, Some(label))
                }
                Some(SegmentsCommand::Note { index, note }) => {
                    at(SegmentAction::Note, index, Some(note))
                }
            })
        }

        CliCommand::Config {
            subcommand: Some(ConfigCommand::Tools { .. }),
            ..
        } => operation_to_swp::<ToolAccessListing>(EmptyOperationArgs {}),
        CliCommand::Config {
            subcommand: Some(ConfigCommand::Texts { seen: true, .. }),
            ..
        } => operation_to_swp::<MarkTextsSeen>(EmptyOperationArgs {}),
        CliCommand::Config {
            subcommand: Some(ConfigCommand::Texts { .. }),
            ..
        } => operation_to_swp::<ListTexts>(EmptyOperationArgs {}),
        CliCommand::Config {
            subcommand: Some(ConfigCommand::Keys { .. }),
            ..
        } => operation_to_swp::<ConfigurationSchema>(EmptyOperationArgs {}),
        CliCommand::Config {
            subcommand: Some(ConfigCommand::Get { key, .. }),
            ..
        } => operation_to_swp::<Configuration>(ConfigArgs {
            key: Some(key.clone()),
            value: None,
        }),
        CliCommand::Config {
            subcommand: Some(ConfigCommand::Set { key, value, .. }),
            ..
        } => operation_to_swp::<Configuration>(ConfigArgs {
            key: Some(key.clone()),
            value: Some(value.clone()),
        }),
        CliCommand::Config { check: true, .. } => {
            operation_to_swp::<CheckConfiguration>(EmptyOperationArgs {})
        }
        CliCommand::Config { .. } => operation_to_swp::<Configuration>(ConfigArgs {
            key: None,
            value: None,
        }),

        CliCommand::Usage { .. } => usage_to_swp(cmd, character),
    }
}

pub(crate) fn absolute_path(path: &Path) -> String {
    if path.is_absolute() {
        return path.display().to_string();
    }
    std::env::current_dir()
        .map_or_else(|_| path.to_path_buf(), |cwd| cwd.join(path))
        .display()
        .to_string()
}

fn msg_to_swp(cmd: &MsgCommand) -> Option<(&'static str, serde_json::Value)> {
    match cmd {
        MsgCommand::Send { system: false, .. } | MsgCommand::Regen { .. } => None,
        MsgCommand::Send {
            system: true,
            message,
            ..
        } => operation_to_swp::<InjectSystem>(InjectSystemArgs {
            text: message.join(" "),
        }),
        MsgCommand::Alt {
            selector, msg_ref, ..
        } => Some(alt_command_to_swp(selector.as_deref(), msg_ref.as_deref())),
        MsgCommand::Edit {
            msg_ref, content, ..
        } => operation_to_swp::<EditMessage>(EditMessageArgs {
            reference: msg_ref.clone(),
            content: content.join(" "),
        }),
        MsgCommand::Delete { msg_refs, .. } => {
            operation_to_swp::<DeleteMessages>(DeleteMessagesArgs {
                refs: MessageReferences::Many(msg_refs.clone()),
            })
        }
        MsgCommand::Like(options) => mark_to_swp(options, MarkKind::Like),
        MsgCommand::Dislike(options) => mark_to_swp(options, MarkKind::Dislike),
        MsgCommand::Unmark {
            msg_ref,
            attempt,
            phrase,
            ..
        } => operation_to_swp::<UnmarkReply>(UnmarkArgs {
            reference: msg_ref.clone(),
            position: *attempt,
            phrase: phrase.clone(),
        }),
        MsgCommand::Marks { msg_refs, .. } => operation_to_swp::<ListMarks>(ListMarksArgs {
            refs: (!msg_refs.is_empty()).then(|| MessageReferences::Many(msg_refs.clone())),
        }),
    }
}

fn mark_to_swp(options: &MarkOptions, kind: MarkKind) -> Option<(&'static str, serde_json::Value)> {
    operation_to_swp::<MarkReply>(MarkArgs {
        reference: options.msg_ref.clone(),
        position: options.attempt,
        kind,
        phrase: options.phrase.clone(),
        reason: options.reason.clone(),
        tags: (!options.tags.is_empty()).then(|| options.tags.clone()),
    })
}

fn log_to_swp(cmd: &CliCommand) -> Option<(&'static str, serde_json::Value)> {
    let CliCommand::Log {
        msg_ref,
        role,
        count,
        segment,
        ..
    } = cmd
    else {
        return None;
    };
    if let Some(r) = msg_ref {
        return operation_to_swp::<GetMessage>(GetMessageArgs {
            reference: r.clone(),
            role: role.map(LogRole::as_protocol_role),
        });
    }
    operation_to_swp::<ConversationLog>(ConversationLogArgs {
        turns: Some(u64::from(*count)),
        count: None,
        role: role.map(LogRole::as_protocol_role),
        segment: segment.map(u64::from),
    })
}

fn operation_to_swp<O: Operation>(input: O::Input) -> Option<(&'static str, serde_json::Value)> {
    serde_json::to_value(input).ok().map(|args| (O::NAME, args))
}

fn trace_to_swp(cmd: &CliCommand) -> Option<(&'static str, serde_json::Value)> {
    let CliCommand::Trace {
        subcommand: Some(subcommand),
    } = cmd
    else {
        return None;
    };
    match subcommand {
        TraceCommand::Wakes { count, .. } => operation_to_swp::<ReadTranscript>(TranscriptArgs {
            source: Some(TranscriptSource::Wake),
            count: Some(*count),
        }),
        TraceCommand::Errors { count, .. } => {
            operation_to_swp::<ReadErrorLog>(DiagnosticCountArgs {
                count: Some(*count),
            })
        }
        TraceCommand::Events { count, .. } => {
            operation_to_swp::<ReadWakeLog>(DiagnosticCountArgs {
                count: Some(*count),
            })
        }
        TraceCommand::Subagent { id, count, .. } => {
            operation_to_swp::<ReadSubagentTraces>(SubagentTraceArgs {
                ids: id.as_ref().map(|one| vec![one.clone()]),
                count: id.is_none().then_some(*count),
            })
        }
        TraceCommand::Calls {
            id,
            count,
            call_type,
            diff,
            against,
            wire,
            ..
        } => operation_to_swp::<InspectCalls>(CallLogArgs {
            id: *id,
            count: id.is_none().then_some(*count),
            call_type: call_type.clone(),
            character: None,
            diff: diff.then_some(true),
            against: *against,
            wire: wire.then_some(true),
        }),
    }
}

fn model_to_swp(cmd: &CliCommand) -> Option<(&'static str, serde_json::Value)> {
    let CliCommand::Model {
        subcommand,
        info,
        reset,
        all,
        favorites,
        ..
    } = cmd
    else {
        return None;
    };
    match subcommand {
        Some(ModelCommand::Info { name, target }) => {
            operation_to_swp::<InspectModel>(ModelInfoArgs {
                name: Some(name.clone().unwrap_or_default()),
                ..target.operation_args()
            })
        }
        Some(ModelCommand::Use { name, target }) => {
            let selected = target.operation_args();
            operation_to_swp::<SwitchModel>(SwitchModelArgs {
                name: Some(name.clone()),
                include_hidden: all.then_some(true),
                background_task: selected.background_task,
                subagent: selected.subagent,
            })
        }
        Some(ModelCommand::Fav { name }) => operation_to_swp::<FavoriteModel>(FavoriteModelArgs {
            name: name.clone(),
            favorite: Some(true),
        }),
        Some(ModelCommand::Unfav { name }) => {
            operation_to_swp::<FavoriteModel>(FavoriteModelArgs {
                name: name.clone(),
                favorite: Some(false),
            })
        }
        Some(ModelCommand::Reset { target }) => {
            let selected = target.operation_args();
            operation_to_swp::<ResetModel>(ResetModelArgs {
                background_task: selected.background_task,
                subagent: selected.subagent,
            })
        }
        Some(ModelCommand::Setting {
            key,
            value,
            global,
            reset: setting_reset,
            target,
            model,
            ..
        }) => {
            let selected = target.operation_args();
            if let Some(setting_key) = key
                && (*setting_reset || value.is_some())
            {
                return operation_to_swp::<SetModelSetting>(SetModelSettingArgs {
                    key: setting_key.clone(),
                    name: model.clone(),
                    value: if *setting_reset {
                        Some(serde_json::Value::Null)
                    } else {
                        value
                            .as_ref()
                            .map(|raw_value| parse_setting_value(setting_key, raw_value))
                    },
                    scope: Some(if *global {
                        ModelPreferenceScope::Global
                    } else {
                        ModelPreferenceScope::Character
                    }),
                    background_task: selected.background_task,
                    subagent: selected.subagent,
                });
            }
            operation_to_swp::<ModelSettings>(ModelSettingsArgs {
                name: model.clone(),
                key: key.clone(),
                overview: (key.is_none() && target.is_bare() && model.is_none()).then_some(true),
                background_task: selected.background_task,
                subagent: selected.subagent,
            })
        }
        None if *reset => operation_to_swp::<ResetModel>(ResetModelArgs::default()),
        None if *info => operation_to_swp::<InspectModel>(ModelInfoArgs::default()),
        None => operation_to_swp::<ListModels>(ListModelsArgs {
            include_hidden: all.then_some(true),
            favorites_only: favorites.then_some(true),
        }),
    }
}

fn provider_to_swp(cmd: &CliCommand) -> Option<(&'static str, serde_json::Value)> {
    if let CliCommand::Provider {
        subcommand: Some(subcommand),
        ..
    } = cmd
        && matches!(
            subcommand,
            ProviderCommand::Add(_) | ProviderCommand::Named(_)
        )
    {
        return match provider_plan(subcommand).ok()? {
            ProviderPlan::Op { name, args } | ProviderPlan::Confirm { name, args, .. } => {
                Some((name, args))
            }
            ProviderPlan::Add { args, .. } => Some(("add_provider", args)),
            ProviderPlan::SignIn(request) => Some(("start_sign_in", request.args())),
            ProviderPlan::Key(_) => None,
        };
    }
    let CliCommand::Provider { subcommand, .. } = cmd else {
        return None;
    };
    match subcommand {
        Some(ProviderCommand::Models { name, all, .. }) => {
            operation_to_swp::<ListProviderModels>(ProviderModelsArgs {
                provider: name.clone(),
                include_hidden: Some(*all),
            })
        }
        Some(ProviderCommand::Refresh {
            name: Some(name), ..
        }) => operation_to_swp::<RefreshProviderModels>(ProviderArgs {
            provider: name.clone(),
        }),
        Some(ProviderCommand::Refresh { name: None, .. }) => {
            operation_to_swp::<RefreshAllProviderModels>(EmptyOperationArgs {})
        }
        Some(ProviderCommand::Add(_) | ProviderCommand::Named(_)) => None,
        None => operation_to_swp::<ListProviders>(EmptyOperationArgs {}),
    }
}

fn compact_to_swp(cmd: &CliCommand) -> Option<(&'static str, serde_json::Value)> {
    let CliCommand::Compact { keep_turns, .. } = cmd else {
        return None;
    };
    operation_to_swp::<CompactConversation>(CompactArgs {
        dry_run: None,
        keep_turns: keep_turns.map(u64::from),
    })
}

fn usage_to_swp(
    cmd: &CliCommand,
    selected: Option<&str>,
) -> Option<(&'static str, serde_json::Value)> {
    use shore_common::protocol::operations::{UsageArgs, UsageReport};
    let CliCommand::Usage {
        subcommand,
        last,
        provider,
        api_key,
        model,
        call_type,
        json: _,
    } = cmd
    else {
        return None;
    };
    let (budget, anomalies) = match subcommand {
        Some(UsageCommand::Budgets) => (true, false),
        Some(UsageCommand::Anomalies) => (false, true),
        Some(
            UsageCommand::By { .. }
            | UsageCommand::Cache
            | UsageCommand::Limits
            | UsageCommand::Export { .. },
        )
        | None => (false, false),
    };
    let tab_separated = match subcommand {
        Some(UsageCommand::Export { tsv }) => Some(*tsv),
        _ => None,
    };
    let group_by = match subcommand {
        Some(UsageCommand::By { dimension }) => Some(dimension.wire()),
        _ => None,
    };
    operation_to_swp::<UsageReport>(UsageArgs {
        last: Some(last.clone()),
        character: Some(selected.map(str::to_owned)),
        provider: Some(provider.clone()),
        api_key: Some(api_key.clone()),
        model: Some(model.clone()),
        call_type: Some(call_type.clone()),
        group_by: Some(group_by),
        budget: Some(budget),
        anomalies: Some(anomalies),
        export_csv: Some(tab_separated == Some(false)),
        export_tsv: Some(tab_separated == Some(true)),
    })
}

#[cfg(test)]
mod provider_key_tests {
    use super::{Cli, CliCommand, KeyInput, ProviderPlan, provider_plan};
    use clap::Parser;
    use serde_json::json;

    fn provider_command(argv: &[&str]) -> super::ProviderCommand {
        let cli = Cli::try_parse_from(std::iter::once("shore").chain(argv.iter().copied()))
            .unwrap_or_else(|error| panic!("{argv:?}: {error}"));
        let Some(CliCommand::Provider {
            subcommand: Some(subcommand),
            ..
        }) = cli.command
        else {
            panic!("{argv:?} is not a provider command");
        };
        subcommand
    }

    fn plan(argv: &[&str]) -> ProviderPlan {
        provider_plan(&provider_command(argv)).unwrap_or_else(|error| panic!("{argv:?}: {error}"))
    }

    #[test]
    fn keys_are_asked_for_rather_than_taken_from_the_command_line() {
        let ProviderPlan::Key(request) = plan(&["provider", "openrouter", "auth", "--add", "work"])
        else {
            panic!("auth --add should ask for the key");
        };
        assert_eq!(
            request.input,
            KeyInput::Prompt,
            "the key is prompted for by default"
        );
        assert_eq!(
            request.operation(Some("sk-typed")),
            (
                "add_credential",
                json!({"provider": "openrouter", "name": "work", "secret": "sk-typed"})
            ),
            "the typed key travels only in the request",
        );
        let ProviderPlan::Key(piped) = plan(&[
            "provider",
            "openrouter",
            "auth",
            "--add",
            "--stdin",
            "--no-check",
        ]) else {
            panic!("--stdin should read the key");
        };
        assert_eq!(piped.input, KeyInput::Stdin, "--stdin reads standard input");
        let ProviderPlan::Key(env) = plan(&[
            "provider",
            "openrouter",
            "auth",
            "--add",
            "ci",
            "--env",
            "OPENROUTER_CI_KEY",
        ]) else {
            panic!("--env should point at a variable");
        };
        assert_eq!(
            env.operation(None),
            (
                "add_credential",
                json!({"provider": "openrouter", "name": "ci", "env": "OPENROUTER_CI_KEY"})
            ),
            "--env sends only the variable's name",
        );
        let ProviderPlan::Key(replace) =
            plan(&["provider", "openrouter", "auth", "work", "--replace"])
        else {
            panic!("--replace should ask for the new key");
        };
        assert_eq!(
            replace.operation(Some("sk-new")),
            (
                "update_credential",
                json!({"provider": "openrouter", "credential": "work", "secret": "sk-new"})
            ),
            "--replace changes the stored value",
        );
    }

    #[test]
    fn adding_a_known_provider_goes_on_to_its_key() {
        let ProviderPlan::Add {
            args,
            key: Some(key),
        } = plan(&["provider", "add", "openrouter"])
        else {
            panic!("adding openrouter should go on to its key");
        };
        assert_eq!(
            args,
            json!({"name": "openrouter"}),
            "a known provider needs only its name"
        );
        assert_eq!(key.input, KeyInput::Prompt, "then its key is asked for");
        let ProviderPlan::Add { key: None, .. } = plan(&[
            "provider",
            "add",
            "local",
            "--sdk",
            "openai",
            "--base-url",
            "http://x/v1",
            "--no-auth",
        ]) else {
            panic!("a provider without auth should not ask for a key");
        };
        let ProviderPlan::Add { key: None, .. } = plan(&["provider", "add", "claude_agent"]) else {
            panic!("claude_agent signs in with logins, not keys");
        };
    }

    fn refused(argv: &[&str]) -> String {
        provider_plan(&provider_command(argv))
            .err()
            .unwrap_or_else(|| panic!("{argv:?} should be refused"))
    }

    fn op(argv: &[&str]) -> (&'static str, serde_json::Value) {
        match plan(argv) {
            ProviderPlan::Op { name, args } => (name, args),
            ProviderPlan::Confirm { .. }
            | ProviderPlan::Key(_)
            | ProviderPlan::SignIn(_)
            | ProviderPlan::Add { .. } => panic!("{argv:?} should be a plain operation"),
        }
    }

    #[test]
    fn a_login_s_limits_are_sent_as_fractions_of_each_window() {
        assert_eq!(
            op(&[
                "provider",
                "claude_agent",
                "limit",
                "main",
                "--session",
                "80%",
                "--weekly",
                " 50 ",
            ]),
            (
                "set_credential_limit",
                json!({"windows": [{"window": "session", "limit": 0.8}, {"window": "weekly", "limit": 0.5}], "provider": "claude_agent", "credential": "main"})
            )
        );
        assert_eq!(
            op(&[
                "provider",
                "claude_agent",
                "limit",
                "main",
                "--weekly",
                "100%"
            ]),
            (
                "set_credential_limit",
                json!({"windows": [{"window": "weekly", "limit": 1.0}], "provider": "claude_agent", "credential": "main"})
            )
        );
        assert_eq!(
            op(&[
                "provider",
                "claude_agent",
                "limit",
                "main",
                "--session",
                "off"
            ]),
            (
                "set_credential_limit",
                json!({"windows": [{"window": "session", "limit": null}], "provider": "claude_agent", "credential": "main"})
            )
        );
        for (given, problem) in [
            (
                "0%",
                "--session takes a percentage above 0 and at most 100, or off; got \"0%\"",
            ),
            (
                "100.5",
                "--session takes a percentage above 0 and at most 100, or off; got \"100.5\"",
            ),
            (
                "lots",
                "--session takes a percentage like 80%, or off; got \"lots\"",
            ),
        ] {
            assert_eq!(
                refused(&[
                    "provider",
                    "claude_agent",
                    "limit",
                    "main",
                    "--session",
                    given
                ]),
                problem
            );
        }
    }

    #[test]
    fn ignored_models_are_set_as_a_list() {
        assert_eq!(
            op(&[
                "provider",
                "openrouter",
                "set",
                "ignore-models",
                "gpt-*,",
                "claude-2,,"
            ]),
            (
                "update_provider",
                json!({"provider": "openrouter", "ignore_models": ["gpt-*", "claude-2"]})
            )
        );
    }

    #[test]
    fn auth_without_a_key_name_adds_a_piped_or_named_key_and_otherwise_lists_them() {
        let ProviderPlan::Key(piped) = plan(&["provider", "openrouter", "auth", "--stdin"]) else {
            panic!("--stdin alone should read a key");
        };
        assert_eq!(
            (piped.input, piped.name, piped.replace),
            (KeyInput::Stdin, None, None)
        );
        let ProviderPlan::Key(named) = plan(&["provider", "openrouter", "auth", "--env", "KEY"])
        else {
            panic!("--env alone should name a key");
        };
        assert_eq!(named.input, KeyInput::Env("KEY".to_owned()));
        assert_eq!(
            op(&["provider", "openrouter", "auth"]),
            ("provider_detail", json!({"provider": "openrouter"}))
        );
        assert_eq!(
            refused(&[
                "provider",
                "openrouter",
                "auth",
                "work",
                "--test",
                "--remove"
            ]),
            "pick one of --test, --replace, --disable, --enable, --rename, --login and --remove"
        );
    }

    #[test]
    fn only_a_key_that_would_be_typed_in_may_turn_out_to_be_a_sign_in() {
        let asks = |argv: &[&str]| match plan(argv) {
            ProviderPlan::Key(request) => request.asks_for_a_key(),
            ProviderPlan::Op { .. }
            | ProviderPlan::Confirm { .. }
            | ProviderPlan::SignIn(_)
            | ProviderPlan::Add { .. } => panic!("{argv:?} should add or replace a key"),
        };
        assert!(asks(&["provider", "claude_agent", "auth", "--add", "work"]));
        assert!(!asks(&[
            "provider",
            "claude_agent",
            "auth",
            "--add",
            "work",
            "--stdin"
        ]));
        assert!(!asks(&[
            "provider",
            "claude_agent",
            "auth",
            "work",
            "--replace"
        ]));
    }

    #[test]
    fn a_sign_in_names_its_login_only_when_it_has_one_and_says_when_it_adds_one() {
        let ProviderPlan::SignIn(again) =
            plan(&["provider", "claude_agent", "auth", "main", "--login"])
        else {
            panic!("--login should sign in again");
        };
        assert_eq!(
            again.args(),
            json!({"provider": "claude_agent", "credential": "main"})
        );
        let ProviderPlan::Key(added) = plan(&["provider", "claude_agent", "auth", "--add", ""])
        else {
            panic!("--add should add");
        };
        assert_eq!(
            added.sign_in().args(),
            json!({"provider": "claude_agent", "add": true})
        );
    }

    #[test]
    fn removals_ask_first_unless_told_not_to() {
        let ProviderPlan::Confirm { yes: false, .. } = plan(&["provider", "openrouter", "remove"])
        else {
            panic!("removing a provider should ask first");
        };
        let ProviderPlan::Confirm { yes: true, .. } = plan(&[
            "provider",
            "openrouter",
            "auth",
            "work",
            "--remove",
            "--yes",
        ]) else {
            panic!("--yes should skip the question");
        };
    }
}

#[cfg(test)]
mod tests {
    use clap::{CommandFactory as _, FromArgMatches as _, Parser};

    use super::*;

    fn parse(args: &[&str]) -> Cli {
        try_parse(args).unwrap_or_else(|error| panic!("{error}"))
    }

    fn try_parse(args: &[&str]) -> Result<Cli, clap::Error> {
        let mut full = vec!["shore"];
        full.extend_from_slice(args);
        let matches = Cli::command()
            .mut_arg("character", |arg| arg.env(None))
            .mut_arg("thread", |arg| arg.env(None))
            .mut_arg("addr", |arg| arg.env(None))
            .try_get_matches_from(full)?;
        Cli::from_arg_matches(&matches)
    }

    fn parsed_command(cli: &Cli) -> &CliCommand {
        let Some(command) = cli.command.as_ref() else {
            panic!("expected a command");
        };
        command
    }

    #[test]
    fn a_regenerate_takes_another_take_or_a_reason_with_tags_and_old_guidance_is_a_reason() {
        type Case<'case> = (
            &'case [&'case str],
            bool,
            Option<&'case str>,
            &'case [&'case str],
        );
        let cases: [Case<'_>; 4] = [
            (&["msg", "regen"], false, None, &[]),
            (&["msg", "regen", "--another-take"], true, None, &[]),
            (
                &[
                    "msg",
                    "regen",
                    "-r",
                    "flat",
                    "--tag",
                    "too long",
                    "--tag",
                    "repetitive",
                ],
                false,
                Some("flat"),
                &["too long", "repetitive"],
            ),
            (
                &["msg", "regen", "-g", "warmer"],
                false,
                Some("warmer"),
                &[],
            ),
        ];
        for (args, take, why, tagged) in cases {
            let cli = parse(args);
            let CliCommand::Msg {
                command:
                    MsgCommand::Regen {
                        another_take,
                        reason,
                        tags,
                    },
            } = parsed_command(&cli)
            else {
                panic!("{args:?} should parse as a regenerate");
            };
            assert_eq!(*another_take, take, "{args:?}");
            assert_eq!(reason.as_deref(), why, "{args:?}");
            assert_eq!(tags, tagged, "{args:?}");
        }
    }

    #[test]
    fn each_command_line_sends_the_daemon_exactly_this_command() {
        use serde_json::json;
        type Sent<'name> = Option<(&'name str, serde_json::Value)>;
        let cases: Vec<(&[&str], Sent<'_>)> = vec![
            (&["msg", "send", "hello", "world"], None),
            (
                &["msg", "send", "-i", "photo.jpg", "describe", "this"],
                None,
            ),
            (
                &["msg", "send", "-i", "a.jpg", "-i", "b.png", "compare"],
                None,
            ),
            (&["msg", "regen"], None),
            (&["msg", "regen", "--guidance", "be more concise"], None),
            (&["msg", "regen", "--another-take"], None),
            (&["msg", "like"], Some(("mark", json!({"kind": "like"})))),
            (
                &[
                    "msg",
                    "dislike",
                    "-2",
                    "--attempt",
                    "1",
                    "--phrase",
                    "the sea",
                    "--reason",
                    "flat",
                    "--tag",
                    "too long",
                    "--tag",
                    "repetitive",
                ],
                Some((
                    "mark",
                    json!({"ref": "-2", "position": 1, "kind": "dislike", "phrase": "the sea", "reason": "flat", "tags": ["too long", "repetitive"]}),
                )),
            ),
            (&["msg", "unmark"], Some(("unmark", json!({})))),
            (
                &["msg", "unmark", "m_1", "-a", "2", "-p", "the sea", "--json"],
                Some((
                    "unmark",
                    json!({"ref": "m_1", "position": 2, "phrase": "the sea"}),
                )),
            ),
            (&["msg", "marks"], Some(("marks", json!({})))),
            (
                &["msg", "marks", "last", "-1"],
                Some(("marks", json!({"refs": ["last", "-1"]}))),
            ),
            (&["msg", "alt"], Some(("list_alternatives", json!({})))),
            (
                &["msg", "alt", "2", "--ref", "-1", "--json"],
                Some(("alt", json!({"ref": "-1", "position": 2}))),
            ),
            (&["log"], Some(("log", json!({"turns": 64})))),
            (
                &["log", "--turns", "50"],
                Some(("log", json!({"turns": 50}))),
            ),
            (&["log", "last"], Some(("get", json!({"ref": "last"})))),
            (
                &["log", "last", "--role", "user"],
                Some(("get", json!({"ref": "last", "role": "user"}))),
            ),
            (
                &["log", "--role", "character"],
                Some(("log", json!({"turns": 64, "role": "assistant"}))),
            ),
            (&["log", "3"], Some(("get", json!({"ref": "3"})))),
            (
                &["msg", "edit", "msg_123", "new", "text"],
                Some(("edit", json!({"ref": "msg_123", "content": "new text"}))),
            ),
            (
                &["msg", "edit", "last", "updated"],
                Some(("edit", json!({"ref": "last", "content": "updated"}))),
            ),
            (
                &["msg", "edit", "-1", "new", "text"],
                Some(("edit", json!({"ref": "-1", "content": "new text"}))),
            ),
            (
                &["msg", "delete", "msg_456"],
                Some(("delete", json!({"refs": ["msg_456"]}))),
            ),
            (
                &["msg", "delete", "-1"],
                Some(("delete", json!({"refs": ["-1"]}))),
            ),
            (
                &["msg", "delete", "-1", "-2", "msg_456"],
                Some(("delete", json!({"refs": ["-1", "-2", "msg_456"]}))),
            ),
            (&["character"], None),
            (&["character", "use", "alice"], None),
            (&["character", "new", "alice"], None),
            (
                &[
                    "character",
                    "delete",
                    "alice",
                    "--archive",
                    "/tmp/alice.tar.gz",
                ],
                None,
            ),
            (
                &["character", "delete", "alice", "--export", "/tmp/alice.tar"],
                None,
            ),
            (&["thread"], Some(("list_threads", json!({})))),
            (
                &["thread", "use", "scratch"],
                Some(("switch_thread", json!({"name": "scratch"}))),
            ),
            (
                &[
                    "thread",
                    "new",
                    "eval",
                    "--label",
                    "Agent SDK eval",
                    "--model",
                    "claude-agent:opus5",
                    "--compaction",
                ],
                Some((
                    "create_thread",
                    json!({"name": "eval", "label": "Agent SDK eval", "model": "claude-agent:opus5", "compaction": true}),
                )),
            ),
            (
                &[
                    "thread",
                    "new",
                    "lighthouse",
                    "--purpose",
                    "The lighthouse story",
                    "--pin",
                    "stories/lighthouse.md",
                    "--pin",
                    "!git log --oneline -5",
                ],
                Some((
                    "create_thread",
                    json!({"name": "lighthouse", "label": null, "model": null, "compaction": false, "purpose": "The lighthouse story", "pins": ["stories/lighthouse.md", "!git log --oneline -5"]}),
                )),
            ),
            (
                &["thread", "purpose", "lighthouse"],
                Some((
                    "thread_purpose",
                    json!({"name": "lighthouse", "purpose": null}),
                )),
            ),
            (
                &[
                    "thread",
                    "pins",
                    "lighthouse",
                    "stories/lighthouse.md",
                    "!date",
                ],
                Some((
                    "thread_pins",
                    json!({"name": "lighthouse", "pins": ["stories/lighthouse.md", "!date"]}),
                )),
            ),
            (
                &[
                    "thread",
                    "files",
                    "lighthouse",
                    "stories/lighthouse.md",
                    "!date",
                ],
                Some((
                    "thread_pins",
                    json!({"name": "lighthouse", "pins": ["stories/lighthouse.md", "!date"]}),
                )),
            ),
            (
                &[
                    "thread",
                    "new",
                    "lighthouse",
                    "--file",
                    "stories/lighthouse.md",
                    "--pin",
                    "!date",
                ],
                Some((
                    "create_thread",
                    json!({"name": "lighthouse", "label": null, "model": null, "compaction": false, "pins": ["stories/lighthouse.md", "!date"]}),
                )),
            ),
            (
                &["thread", "lock", "lighthouse"],
                Some(("thread_lock", json!({"name": "lighthouse", "locked": true}))),
            ),
            (
                &["thread", "unlock", "lighthouse"],
                Some((
                    "thread_lock",
                    json!({"name": "lighthouse", "locked": false}),
                )),
            ),
            (
                &["thread", "hold", "lighthouse"],
                Some((
                    "thread_hold",
                    json!({"name": "lighthouse", "on_hold": true}),
                )),
            ),
            (
                &["thread", "resume", "lighthouse"],
                Some((
                    "thread_hold",
                    json!({"name": "lighthouse", "on_hold": false}),
                )),
            ),
            (
                &["thread", "unarchive", "lighthouse"],
                Some(("unarchive_thread", json!({"name": "lighthouse"}))),
            ),
            (
                &["thread", "compaction", "lighthouse", "on"],
                Some((
                    "thread_compaction",
                    json!({"name": "lighthouse", "compaction": true}),
                )),
            ),
            (
                &[
                    "thread",
                    "move",
                    "lighthouse",
                    "--folder",
                    "Stories",
                    "--before",
                    "tide",
                ],
                Some((
                    "thread_move",
                    json!({"name": "lighthouse", "folder": "Stories", "before": "tide"}),
                )),
            ),
            (
                &["thread", "move", "lighthouse", "--no-folder"],
                Some((
                    "thread_move",
                    json!({"name": "lighthouse", "folder": "", "before": null}),
                )),
            ),
            (
                &["thread", "sort", "activity"],
                Some(("thread_sort", json!({"by_activity": true}))),
            ),
            (
                &["thread", "folder", "new", "Stories"],
                Some(("thread_folder_create", json!({"name": "Stories"}))),
            ),
            (
                &["thread", "folder", "sort", "Stories", "manual"],
                Some((
                    "thread_folder_sort",
                    json!({"name": "Stories", "by_activity": false}),
                )),
            ),
            (
                &["character", "info"],
                Some(("character_info", json!({"name": ""}))),
            ),
            (&["status"], Some(("status", json!({})))),
            (&["presence"], Some(("presence", json!({})))),
            (
                &["presence", "at work", "in bed"],
                Some(("presence", json!({"on": ["at work", "in bed"]}))),
            ),
            (
                &["presence", "--clear"],
                Some(("presence", json!({"clear": true}))),
            ),
            (
                &[
                    "presence",
                    "in bed",
                    "--off",
                    "on the couch",
                    "--off",
                    "out",
                ],
                Some((
                    "presence",
                    json!({"on": ["in bed"], "off": ["on the couch", "out"]}),
                )),
            ),
            (
                &["presence", "--forget", "slep"],
                Some(("presence", json!({"forget": ["slep"]}))),
            ),
            (
                &["trace", "errors", "-n", "5"],
                Some(("error_log", json!({"count": 5}))),
            ),
            (&["debug", "wake_now"], Some(("wake_now", json!({})))),
            (&["debug", "set_dormant"], Some(("set_dormant", json!({})))),
            (&["debug", "set_active"], Some(("set_active", json!({})))),
            (&["debug", "wake-now"], Some(("wake_now", json!({})))),
            (&["debug", "set-dormant"], Some(("set_dormant", json!({})))),
            (&["debug", "set-awake"], Some(("set_active", json!({})))),
            (
                &["debug", "keepalive-ping"],
                Some(("keepalive_ping_now", json!({}))),
            ),
            (
                &["debug", "keepalive_ping_now"],
                Some(("keepalive_ping_now", json!({}))),
            ),
            (
                &["debug", "start-triggers"],
                Some(("session_activate", json!({}))),
            ),
            (
                &["debug", "session_activate"],
                Some(("session_activate", json!({}))),
            ),
            (
                &["model", "use", "haiku", "--wake"],
                Some((
                    "switch_model",
                    json!({"name": "haiku", "background_task": "wake"}),
                )),
            ),
            (
                &["model", "use", "haiku", "--background"],
                Some((
                    "switch_model",
                    json!({"name": "haiku", "background_task": "all"}),
                )),
            ),
            (
                &["model", "use", "haiku", "--background=wake"],
                Some((
                    "switch_model",
                    json!({"name": "haiku", "background_task": "wake"}),
                )),
            ),
            (
                &["model", "reset", "--wake"],
                Some(("reset_model", json!({"background_task": "wake"}))),
            ),
            (
                &["model", "setting", "--wake"],
                Some(("model_settings", json!({"background_task": "wake"}))),
            ),
            (
                &["model", "setting", "--chat"],
                Some(("model_settings", json!({}))),
            ),
            (
                &["model", "setting", "--subagent=memory"],
                Some(("model_settings", json!({"subagent": "memory"}))),
            ),
            (
                &["model", "setting", "temperature", "0.5", "--wake"],
                Some((
                    "set_model_setting",
                    json!({"key": "temperature", "value": "0.5", "scope": "character", "background_task": "wake"}),
                )),
            ),
            (&["model"], Some(("list_models", json!({})))),
            (
                &["model", "use", "claude-haiku-4-5-20251001"],
                Some(("switch_model", json!({"name": "claude-haiku-4-5-20251001"}))),
            ),
            (
                &["model", "info", "opus"],
                Some(("model_info", json!({"name": "opus"}))),
            ),
            (
                &["model", "--all"],
                Some(("list_models", json!({"include_hidden": true}))),
            ),
            (
                &["model", "setting"],
                Some(("model_settings", json!({"overview": true}))),
            ),
            (
                &["model", "setting", "temperature", "0.8"],
                Some((
                    "set_model_setting",
                    json!({"key": "temperature", "value": "0.8", "scope": "character"}),
                )),
            ),
            (
                &["model", "setting", "--reset", "temperature"],
                Some((
                    "set_model_setting",
                    json!({"key": "temperature", "value": null, "scope": "character"}),
                )),
            ),
            (
                &["model", "setting", "--global", "top_p", "0.9"],
                Some((
                    "set_model_setting",
                    json!({"key": "top_p", "value": "0.9", "scope": "global"}),
                )),
            ),
            (&["provider"], Some(("list_providers", json!({})))),
            (
                &["provider", "models", "openrouter"],
                Some((
                    "list_provider_models",
                    json!({"provider": "openrouter", "include_hidden": false}),
                )),
            ),
            (
                &["provider", "models", "openrouter", "--all"],
                Some((
                    "list_provider_models",
                    json!({"provider": "openrouter", "include_hidden": true}),
                )),
            ),
            (
                &["provider", "refresh", "openrouter"],
                Some(("refresh_provider_models", json!({"provider": "openrouter"}))),
            ),
            (
                &["provider", "refresh"],
                Some(("refresh_all_provider_models", json!({}))),
            ),
            (&["provider", "add"], Some(("provider_presets", json!({})))),
            (
                &["provider", "add", "openrouter"],
                Some(("add_provider", json!({"name": "openrouter"}))),
            ),
            (
                &[
                    "provider",
                    "add",
                    "local",
                    "--sdk",
                    "openai",
                    "--base-url",
                    "http://localhost:11434/v1",
                    "--no-auth",
                ],
                Some((
                    "add_provider",
                    json!({"name": "local", "sdk": "openai", "base_url": "http://localhost:11434/v1", "no_auth": true}),
                )),
            ),
            (
                &["provider", "claude-agent"],
                Some(("provider_detail", json!({"provider": "claude-agent"}))),
            ),
            (
                &[
                    "provider",
                    "openrouter",
                    "set",
                    "base-url",
                    "https://example.com/v1",
                ],
                Some((
                    "update_provider",
                    json!({"provider": "openrouter", "base_url": "https://example.com/v1"}),
                )),
            ),
            (
                &["provider", "openrouter", "set", "discover", "off"],
                Some((
                    "update_provider",
                    json!({"provider": "openrouter", "discover": false}),
                )),
            ),
            (
                &["provider", "openrouter", "set", "max-output-tokens", "8192"],
                Some((
                    "update_provider",
                    json!({"provider": "openrouter", "setting": "max_output_tokens", "value": "8192"}),
                )),
            ),
            (
                &["provider", "openrouter", "disable"],
                Some((
                    "update_provider",
                    json!({"provider": "openrouter", "enabled": false}),
                )),
            ),
            (
                &["provider", "openrouter", "remove", "--yes"],
                Some(("remove_provider", json!({"provider": "openrouter"}))),
            ),
            (&["provider", "openrouter", "auth", "--add", "work"], None),
            (
                &[
                    "provider",
                    "openrouter",
                    "auth",
                    "--add",
                    "ci",
                    "--env",
                    "OPENROUTER_CI_KEY",
                ],
                None,
            ),
            (
                &["provider", "openrouter", "auth", "work", "--test"],
                Some((
                    "test_credential",
                    json!({"provider": "openrouter", "credential": "work"}),
                )),
            ),
            (
                &[
                    "provider",
                    "openrouter",
                    "auth",
                    "work",
                    "--rename",
                    "office",
                ],
                Some((
                    "update_credential",
                    json!({"provider": "openrouter", "credential": "work", "rename": "office"}),
                )),
            ),
            (
                &["provider", "openrouter", "auth", "work", "--disable"],
                Some((
                    "update_credential",
                    json!({"provider": "openrouter", "credential": "work", "enabled": false}),
                )),
            ),
            (
                &["provider", "openrouter", "auth", "work", "--enable"],
                Some((
                    "update_credential",
                    json!({"provider": "openrouter", "credential": "work", "enabled": true}),
                )),
            ),
            (
                &[
                    "debug",
                    "tool",
                    "read",
                    "--input",
                    "{\"path\": \"a.md\", \"lines\": [1, 2]}",
                    "path=b.md",
                ],
                Some((
                    "run_tool",
                    json!({"tool": "read", "input": {"lines": [1, 2], "path": "a.md"}, "pairs": {"path": "b.md"}, "raw": false, "describe": false}),
                )),
            ),
            (
                &["provider", "openrouter", "auth", "--order", "work,personal"],
                Some((
                    "order_credentials",
                    json!({"provider": "openrouter", "order": ["work", "personal"]}),
                )),
            ),
            (
                &["provider", "openrouter", "use", "work"],
                Some((
                    "select_credential",
                    json!({"provider": "openrouter", "credential": "work"}),
                )),
            ),
            (
                &["provider", "openrouter", "use", "--auto"],
                Some((
                    "select_credential",
                    json!({"provider": "openrouter", "credential": null}),
                )),
            ),
            (
                &[
                    "provider",
                    "openrouter",
                    "limit",
                    "work",
                    "--spend",
                    "20/month",
                ],
                Some((
                    "set_credential_limit",
                    json!({"provider": "openrouter", "credential": "work", "cost_usd": 20.0, "period": "month"}),
                )),
            ),
            (
                &["provider", "openrouter", "limit", "work", "--spend", "off"],
                Some((
                    "set_credential_limit",
                    json!({"provider": "openrouter", "credential": "work", "cost_usd": null}),
                )),
            ),
            (
                &["segments", "show", "4"],
                Some(("segments", json!({"action": "show", "index": 4}))),
            ),
            (&["config"], Some(("config", json!({})))),
            (
                &["config", "get", "chat.model"],
                Some(("config", json!({"key": "chat.model"}))),
            ),
            (
                &["config", "set", "chat.model", "claude-haiku-4-5-20251001"],
                Some((
                    "config",
                    json!({"key": "chat.model", "value": "claude-haiku-4-5-20251001"}),
                )),
            ),
            (&["config", "reload"], None),
            (&["config", "reload", "-y"], None),
            (&["config", "--path"], None),
            (
                &["debug", "keepalive_ping_now"],
                Some(("keepalive_ping_now", json!({}))),
            ),
            (
                &["debug", "session_activate"],
                Some(("session_activate", json!({}))),
            ),
            (&["completions", "fish"], None),
            (&["completions", "bash"], None),
            (&["completions", "zsh"], None),
            (
                &["usage"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": null, "budget": false, "anomalies": false, "export_csv": false, "export_tsv": false}),
                )),
            ),
            (
                &["usage", "--call-type", "message"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": "message", "group_by": null, "budget": false, "anomalies": false, "export_csv": false, "export_tsv": false}),
                )),
            ),
            (
                &["model", "--favorites"],
                Some(("list_models", json!({"favorites_only": true}))),
            ),
            (
                &["model", "-f"],
                Some(("list_models", json!({"favorites_only": true}))),
            ),
            (&["compact"], Some(("compact", json!({})))),
            (
                &["compact", "0"],
                Some(("compact", json!({"keep_turns": 0}))),
            ),
            (
                &["compact", "8"],
                Some(("compact", json!({"keep_turns": 8}))),
            ),
            (
                &["-c", "ada", "usage"],
                Some((
                    "usage",
                    json!({"last": null, "character": "ada", "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": null, "budget": false, "anomalies": false, "export_csv": false, "export_tsv": false}),
                )),
            ),
            (
                &["msg", "edit", "last", "two", "words"],
                Some(("edit", json!({"ref": "last", "content": "two words"}))),
            ),
            (
                &["msg", "delete", "-1", "-2", "--json"],
                Some(("delete", json!({"refs": ["-1", "-2"]}))),
            ),
            (
                &["msg", "delete", "last", "m_7"],
                Some(("delete", json!({"refs": ["last", "m_7"]}))),
            ),
            (&["segments"], Some(("segments", json!({"action": "list"})))),
            (
                &["segments", "find", "m_1", "m_2"],
                Some((
                    "segments",
                    json!({"action": "find", "msg_ids": ["m_1", "m_2"]}),
                )),
            ),
            (
                &["segments", "label", "3", "the trip"],
                Some((
                    "segments",
                    json!({"action": "label", "index": 3, "value": "the trip"}),
                )),
            ),
            (
                &["segments", "show", "4"],
                Some(("segments", json!({"action": "show", "index": 4}))),
            ),
            (
                &["trace", "calls"],
                Some(("call_log", json!({"count": 20}))),
            ),
            (
                &["trace", "calls", "5"],
                Some(("call_log", json!({"id": 5}))),
            ),
            (
                &["trace", "calls", "5", "--diff", "--against", "3"],
                Some(("call_log", json!({"id": 5, "diff": true, "against": 3}))),
            ),
            (
                &["trace", "calls", "5", "--wire"],
                Some(("call_log", json!({"id": 5, "wire": true}))),
            ),
            (&["model"], Some(("list_models", json!({})))),
            (&["model", "--reset"], Some(("reset_model", json!({})))),
            (&["model", "--info"], Some(("model_info", json!({})))),
            (
                &["model", "setting"],
                Some(("model_settings", json!({"overview": true}))),
            ),
            (
                &["model", "setting", "temperature"],
                Some(("model_settings", json!({"key": "temperature"}))),
            ),
            (
                &["model", "setting", "--model", "opus"],
                Some(("model_settings", json!({"name": "opus"}))),
            ),
            (
                &["usage", "export"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": null, "budget": false, "anomalies": false, "export_csv": true, "export_tsv": false}),
                )),
            ),
            (
                &["usage", "export", "--tsv"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": null, "budget": false, "anomalies": false, "export_csv": false, "export_tsv": true}),
                )),
            ),
            (
                &["usage", "by", "model"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": "model", "budget": false, "anomalies": false, "export_csv": false, "export_tsv": false}),
                )),
            ),
            (
                &["usage", "by", "trigger"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": "trigger", "budget": false, "anomalies": false, "export_csv": false, "export_tsv": false}),
                )),
            ),
            (
                &["usage", "by", "cost-source"],
                Some((
                    "usage",
                    json!({"last": null, "character": null, "provider": null, "api_key": null, "model": null, "call_type": null, "group_by": "cost_source", "budget": false, "anomalies": false, "export_csv": false, "export_tsv": false}),
                )),
            ),
        ];
        for (argv, expected) in cases {
            let cli = parse(argv);
            let sent = to_swp_command(parsed_command(&cli), cli.character.as_deref());
            assert_eq!(
                sent,
                expected,
                "`shore {}` sends the wrong command (None means it is handled locally)",
                argv.join(" ")
            );
        }
    }

    #[test]
    fn a_tool_s_input_must_be_a_json_object() {
        for (given, problem) in [
            (
                "[1, 2]",
                "must be a JSON object, e.g. '{\"path\":\"notes.md\"}'",
            ),
            ("{\"path\":", "not valid JSON: "),
        ] {
            let error = try_parse(&["debug", "tool", "read", "--input", given])
                .err()
                .map(|error| error.to_string())
                .unwrap_or_default();
            assert!(error.contains(problem), "{given}: {error}");
        }
    }

    #[test]
    fn a_call_comparison_or_wire_dump_needs_a_call_id() {
        for argv in [
            &["trace", "calls", "--diff"][..],
            &["trace", "calls", "--wire"],
            &["trace", "calls", "5", "--against", "3"],
        ] {
            assert!(
                try_parse(argv).is_err(),
                "`shore {}` should be refused",
                argv.join(" ")
            );
        }
    }

    #[test]
    fn character_delete_requires_a_name() {
        let err = Cli::try_parse_from(["shore", "character", "delete"])
            .expect_err("a name is not optional");
        assert_eq!(err.kind(), clap::error::ErrorKind::MissingRequiredArgument);
    }

    #[test]
    fn character_delete_is_not_sent_by_the_generic_mapper() {
        let cli = parse(&["character", "delete", "alice", "--yes"]);
        assert!(
            to_swp_command(parsed_command(&cli), None).is_none(),
            "deletion goes through the confirming handler, never the bare mapper",
        );
    }
}
