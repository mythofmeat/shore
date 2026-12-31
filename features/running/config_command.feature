Feature: Settings from the command line
  "shore config" shows the settings that the running daemon uses, and changes
  them in the files where they are written. A key names a setting by the
  sections it is in, such as "chat.model" or "daemon.web.bind_addr".

  Rule: "shore config" shows the settings in use

    Scenario Outline: How much is shown
      When the user runs "<command>"
      Then it shows <settings>

      Examples:
        | command             | settings                                                            |
        | shore config        | what differs from the defaults, and says how to see the rest        |
        | shore config --all  | every setting with its value, and a long text only by its length    |
        | shore config --toml | what differs from the defaults, in the form that a config file has  |
        | shore config --json | every setting with its value, and the defaults beside them, as JSON |

    Scenario: One setting or section is asked for by its key
      Given the config sets "chat.model"
      When the user runs "shore config get chat.model"
      Then it shows that setting alone

    Scenario: A key that Shore doesn't have
      When the user runs "shore config get chat.colour"
      Then the command fails and says that there is no such setting

    Scenario: The keys that can be set are listed
      When the user runs "shore config keys chat"
      Then it lists each key with "chat" in it that can be set, and the type of its value
      And it marks the keys that need a restart

  Rule: Secrets in the config are never shown

    Scenario Outline: A secret is hidden, however it is asked for
      Given the config sets "<setting>"
      When the user asks for that setting, or for all of them
      Then they see that it is set, but not what it is

      Examples:
        | setting                         |
        | mcp.house.env.HOUSE_KEY         |
        | mcp.house.headers.Authorization |

  Rule: "shore config set" changes one value in the file and leaves the rest alone

    Scenario: The comments and the layout stay
      Given the config has:
        """
        [chat]
        model = "anthropic:claude-opus-4-8"
        max_retries = 2 # the network is slow
        """
      When the user runs "shore config set chat.max_retries 5"
      Then only the number has changed in the file

    Scenario Outline: The change goes where the setting already is
      Given the character "ada"
      And <written>
      When the user runs "shore -c ada config set chat.max_retries 5"
      Then the value is changed in <file>

      Examples:
        | written                                                        | file                  |
        | only "config.toml" sets "chat.max_retries"                     | "config.toml"         |
        | "config.toml" and "conf.d/10-chat.toml" set "chat.max_retries" | "conf.d/10-chat.toml" |
        | "config.toml" and ada's own config set "chat.max_retries"      | ada's own config      |
        | no file sets "chat.max_retries"                                | "config.toml"         |

    Scenario: The daemon uses the new value at once
      When the user runs "shore config set tools.max_result_chars 20000"
      Then the running daemon uses the new value
      And the user is shown the old value, the new one and the file

    Scenario: A character has a config of its own
      Given the character "ada", whose own config sets "chat.max_retries" to 3
      When the user runs "shore -c ada config set chat.max_retries 5"
      Then the user is shown 3 as the old value, 5 as the new one, and ada's own config as the file
      And ada still uses the rest of its own config

    Scenario: A setting of the daemon itself waits for a restart
      When the user runs "shore config set daemon.web.max_connections 32"
      Then the value is changed in the file
      And the user is told that it takes effect after a restart

    Scenario: A character with a model of its own keeps it
      Given the character "ada", with a model that was chosen for it
      When the user runs "shore -c ada config set chat.model anthropic:claude-opus-4-8"
      Then the user is told that ada still uses its own model, and how to go back to the default

  Rule: A change that can't work leaves the file as it was

    Scenario Outline: A value is checked before the file is touched
      When the user runs "shore config set <key> <value>"
      Then the command fails and says <why>
      And the file is not changed

      Examples:
        | key              | value   | why                                   |
        | chat.max_retries | many    | that it needs a whole number          |
        | chat.colour      | blue    | that there is no such setting         |
        | chat.model       | nothing | that there is no model with that name |

    Scenario: A change that the config can't load with is taken back
      When the user runs "shore config set daemon.web.max_connections 500"
      Then the command fails and says that it must be between 1 and 256
      And the file is as it was before

    Scenario: A change that a character's own config can't load with is taken back
      Given the character "ada", whose own config sets "images.max_bytes"
      When the user runs "shore -c ada config set images.max_bytes 0"
      Then the command fails and says that it must be from 1 to 3750000
      And ada's own config is as it was before

    Scenario: A value inside a table on one line is left to the user
      Given the config has the line:
        """
        chat = { max_retries = 2 }
        """
      When the user runs "shore config set chat.max_retries 5"
      Then the command fails and names the line to change by hand

  Rule: "shore config check" and "shore config tools" say what would get in the way

    Scenario Outline: A problem that Shore can start with
      Given <problem>
      When the user runs "shore config check"
      Then it warns about <what>

      Examples:
        | problem                                                               | what                                       |
        | no model and no provider in the config                                | the missing models                         |
        | a "chat.model" that can't be found                                    | the default model by its name              |
        | a "chat.model" whose API key isn't set                                | the key and the model that needs it        |
        | a model with a table of its own under "chat", whose API key isn't set | the key and the model that needs it        |
        | an MCP server whose bearer token isn't set                            | the variable and the server                |
        | a "[daemon]" setting in the own config of any character               | the file and the setting that does nothing |
        | a mistake in the own config of any character                          | the character and what is wrong            |

    Scenario: Nothing is in the way
      Given a config without any of those problems
      When the user runs "shore config check"
      Then it says that it found no problems
      And it shows the config folder, the data folder and where the models come from

    Scenario: A tool that isn't there
      Given the config has:
        """
        [tools]
        enabled = ["read", "search"]
        """
      When the user runs "shore config tools"
      Then it shows that "read" is on and "bash" is off
      And it warns that there is no tool "search"

  Rule: "shore config path" prints the config folder

    Scenario Outline: The daemon's folder is preferred over the local one
      Given <state>
      When the user runs "shore config path"
      Then it prints <folder>

      Examples:
        | state                                  | folder                                           |
        | the command line is signed in to Shore | the folder that the daemon reads its config from |
        | Shore is not running                   | the folder that a daemon started here would read |
