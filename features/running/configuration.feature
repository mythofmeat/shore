Feature: Configuration files
  Shore is set up in TOML files in its config folder: "config.toml", the files
  that it includes and the files in "conf.d". A character is a folder in
  "characters", and can have a "config.toml" of its own there. A ".env" file
  beside the main config sets environment variables, such as API keys.

  Rule: The files are read in a fixed order, and the later value wins

    Scenario Outline: The same setting in two files
      Given the character "ada"
      And "chat.model" is set in <earlier> and in <later>
      When Shore starts
      Then ada uses the model from <later>

      Examples:
        | earlier                 | later                   |
        | "config.toml"           | an included file        |
        | an included file        | a file in "conf.d"      |
        | "conf.d/10-models.toml" | "conf.d/20-models.toml" |
        | a file in "conf.d"      | ada's own "config.toml" |

    Scenario: Files add to each other's sections
      Given "config.toml" sets "chat.model"
      And a file in "conf.d" sets "chat.display_name"
      When Shore starts
      Then both settings are in use

    Scenario: A list is taken whole from the later file
      Given the character "ada"
      And "config.toml" lists the "[[prompt]]" part "SOUL.md" and each part Shore writes
      And ada's own config lists only the part "SOUL.md"
      When Shore starts
      Then ada's prompt has only the part "SOUL.md"

    Scenario: An included file that isn't there is passed over
      Given "config.toml" has include = ["extra.toml"]
      And there is no such file
      When Shore starts
      Then Shore uses the rest of the config

    Scenario: A config file named on the command line brings its folder with it
      Given the file "/opt/shore/config.toml"
      When the user runs "shore daemon --config /opt/shore/config.toml"
      Then "/opt/shore" is the config folder
      And the ".env" file, "conf.d" and the characters are taken from there

  Rule: The first start writes a config to begin with

    Scenario: A new installation gets a config
      Given there is no "config.toml"
      When Shore starts
      Then "config.toml" is written, for Anthropic's models with the key in ANTHROPIC_API_KEY
      And its comments say where the rest of the settings are listed

    Scenario: A config that is there is never overwritten
      Given a "config.toml" that the user wrote
      When Shore starts
      Then the file is as the user left it

  Rule: A character's own config can't set what belongs to the daemon

    Scenario: A setting that only the main config can have
      Given the character "ada"
      And ada's own config sets "daemon.shutdown_grace"
      When Shore starts
      Then the setting changes nothing
      And a warning names the file and the setting

  Rule: The ".env" file wins over variables that are already set

    Scenario: A key in both places
      Given the daemon's environment has ANTHROPIC_API_KEY
      And ".env" sets it to another key
      When Shore starts
      Then Shore uses the key from ".env"

    Scenario: A key is taken out of ".env" while Shore runs
      Given the daemon's environment has ANTHROPIC_API_KEY
      And ".env" sets it to another key
      When the user takes that line out of ".env"
      Then Shore uses the key from the environment again

    Scenario: A ".env" file with a mistake is passed over
      Given a line in ".env" has no "="
      When Shore starts
      Then Shore starts without any variable from that file
      And a warning says what is wrong with it

  Rule: A mistake in the config is refused and named

    Scenario Outline: The refusal says where the mistake is
      Given the config has <mistake>
      When Shore starts
      Then Shore refuses to start, and says <what>

      Examples:
        | mistake                           | what                                            |
        | a line that is not TOML           | which file it can't read, and why               |
        | a setting that Shore doesn't have | the name of the setting, and the ones Shore has |
        | a number where text is needed     | which setting it is, and what it needs          |
        | an "include" that is not a list   | that it has to be a list of file paths          |

    Scenario Outline: A setting outside its range is refused
      Given the config sets "<setting>" to less than <least> or more than <most>
      When Shore starts
      Then Shore refuses to start, and says which values it takes

      Examples:
        | setting                     | least    | most     |
        | daemon.web.max_connections  | 1        | 256      |
        | daemon.web.max_queued_bytes | 1 KiB    | 128 MiB  |
        | daemon.web.session_lifetime | 1 minute | 365 days |

  Rule: A length of time is written with its units

    Scenario Outline: A length that Shore understands
      Given a setting for a length of time is "<text>"
      When Shore starts
      Then the length is <length>

      Examples:
        | text   | length           |
        | 250ms  | 250 milliseconds |
        | 90s    | 90 seconds       |
        | 1.5h   | 90 minutes       |
        | 1h 30m | 90 minutes       |
        | 1h30m  | 90 minutes       |
        | 30d    | 30 days          |

    Scenario Outline: A length that Shore refuses
      Given a setting for a length of time is "<text>"
      When Shore starts
      Then Shore refuses to start, because <reason>

      Examples:
        | text | reason                        |
        | 5    | the number has no unit        |
        | m    | the unit has no number        |
        | -5m  | a length can't be negative    |
        | 2w   | weeks are not a unit it knows |

  Rule: A prompt file or a text's file is found from the folder of the config that names it

    Scenario Outline: A relative path
      Given the character "ada"
      And <config> has a "[[prompt]]" part with file = "notes/style.md"
      When Shore reads the file
      Then it is "<place>" in the config folder

      Examples:
        | config                              | place                         |
        | "config.toml"                       | notes/style.md                |
        | the included file "more/extra.toml" | more/notes/style.md           |
        | ada's own "config.toml"             | characters/ada/notes/style.md |
