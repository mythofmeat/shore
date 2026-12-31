Feature: API keys
  Most providers are called with an API key. The user types it into Shore, which
  keeps it on the daemon, or names a variable of the daemon's environment that
  has it. A provider can have several keys, each with a name. A provider that
  the user signs in to has logins instead.

  Rule: A provider without a key in the config uses a variable of the environment

    Scenario Outline: The variable that a provider's key is read from
      Given the provider "<provider>" has no key in the config
      And the daemon's environment has <variable>
      When a message goes to one of its models
      Then the request has the key from <variable>

      Examples:
        | provider    | variable           |
        | anthropic   | ANTHROPIC_API_KEY  |
        | openai      | OPENAI_API_KEY     |
        | gemini      | GEMINI_API_KEY     |
        | openrouter  | OPENROUTER_API_KEY |
        | deepseek    | DEEPSEEK_API_KEY   |
        | moonshotai  | MOONSHOT_API_KEY   |
        | xai         | XAI_API_KEY        |
        | zhipuai     | ZAI_API_KEY        |
        | zai-api     | ZAI_API_KEY        |
        | zai-sub     | ZAI_API_KEY        |
        | nanogpt     | NANOGPT_API_KEY    |
        | opencode-go | OPENCODE_API_KEY   |
        | local       | LLM_API_KEY        |

    Scenario: There is no key at all
      Given the provider "openrouter" has no key in the config
      And the daemon's environment has no OPENROUTER_API_KEY
      When the user sends a message to one of its models
      Then the reply fails without a call to OpenRouter
      And the user is told to add a key in the settings or to set OPENROUTER_API_KEY

  Rule: A key that is typed into Shore stays on the daemon

    Scenario: A key is typed in
      Given the daemon's environment has no OPENROUTER_API_KEY
      When the user runs "shore provider auth add openrouter work" and types a key
      Then the key isn't shown as it is typed
      And it is kept in the data folder, in "provider_secrets.json", which only the daemon's user can read
      And the config has only its name:
        """
        [[providers.openrouter.keys]]
        name = "work"
        """

    Scenario: A key stays in the environment
      Given the daemon's environment has WORK_KEY and no OPENROUTER_API_KEY
      When the user runs "shore provider auth add openrouter work --env WORK_KEY"
      Then Shore keeps no copy of the key
      And the config has the name of the variable:
        """
        [[providers.openrouter.keys]]
        name = "work"
        api_key_env = "WORK_KEY"
        """

    Scenario: Only the end of a key is shown
      Given the provider "openrouter" has the stored key "example-key-1234"
      When the user runs "shore provider show openrouter"
      Then the key is shown only by its last four characters, "1234"

    Scenario: A recorded call doesn't have the key
      Given Shore has recorded a call made with the key "work"
      When the user looks at the request of that call
      Then the value of the key isn't in it

  Rule: A key is checked with its provider before it is saved

    Scenario Outline: What the check finds decides whether the key is saved
      When the user adds a key to the provider "openrouter" and <answer>
      Then the key <outcome>

      Examples:
        | answer                                         | outcome             |
        | OpenRouter accepts it                          | is saved as working |
        | OpenRouter says the key is over its rate limit | is saved as working |
        | OpenRouter rejects it                          | isn't saved         |
        | OpenRouter says the key's quota is used up     | isn't saved         |
        | OpenRouter says it gets too many calls         | isn't saved         |
        | OpenRouter can't be reached                    | isn't saved         |

    Scenario: The user doesn't want the key checked
      When the user runs "shore provider auth add openrouter work --no-check" and types a key
      Then the key is saved as not checked, and OpenRouter isn't asked about it

    Scenario Outline: Something that can't be a key is refused before anyone is asked
      When the user pipes <text> to "shore provider auth add openrouter --stdin"
      Then the command fails, OpenRouter isn't asked and nothing is saved

      Examples:
        | text                      |
        | nothing                   |
        | a text with a space in it |

  Rule: Each key of a provider has a name of its own

    Scenario: Keys are added without a name
      Given the daemon's environment has no OPENROUTER_API_KEY
      When the user adds three keys to the provider "openrouter" without naming them
      Then the keys are called "default", "key2" and "key3"

    Scenario: The key from the environment stays first
      Given the provider "openrouter" uses the key in OPENROUTER_API_KEY
      When the user runs "shore provider auth add openrouter work" and types a key
      Then the key from the environment is listed first, under the name "default"
      And "work" comes after it

    Scenario: A key gets another name
      Given the provider "openrouter" is pinned to the key "work"
      When the user runs "shore provider auth set openrouter work --name office"
      Then the provider is pinned to "office", which has the same key
      And what was spent before stays under the name "work"

  Rule: A key can be replaced, limited and removed

    Scenario Outline: A stored key is only replaced by one that works
      Given the provider "openrouter" has the stored key "work"
      When the user runs "shore provider auth replace openrouter work" and types a key, and <answer>
      Then the command fails, and "work" is still the old key

      Examples:
        | answer                      |
        | OpenRouter rejects it       |
        | OpenRouter can't be reached |

    Scenario: A key in the environment can't be replaced by Shore
      Given the key "work" of the provider "openrouter" is read from WORK_KEY
      When the user runs "shore provider auth replace openrouter work" and types a key
      Then the command fails and says to change WORK_KEY in the daemon's environment

    Scenario Outline: A key gets a spending limit of its own
      Given the provider "openrouter" has the key "work" without a limit
      When the user runs "shore provider auth set openrouter work --spend <limit>"
      Then "work" isn't used any more once <amount> has been spent with it
      And what is spent with other keys doesn't count

      Examples:
        | limit    | amount           |
        | 20/month | $20 in the month |
        | 5/day    | $5 in the day    |
        | 20       | $20 in the month |

    Scenario: The last key is removed
      Given the only key of the provider "openrouter" is the stored key "work"
      When the user runs "shore provider auth remove openrouter work --yes"
      Then Shore deletes the key
      And it says that the provider goes back to OPENROUTER_API_KEY

  Rule: Shore remembers how each key stands

    Scenario Outline: The answer to a call says how its key stands
      When a call with the key "work" <result>
      Then "shore provider show openrouter" says that "work" <standing>
      And it still says so after the daemon restarts

      Examples:
        | result                                        | standing      |
        | is answered                                   | works         |
        | is refused because the key isn't valid        | is invalid    |
        | is refused because the key's quota is used up | is over quota |

    Scenario: A key is checked by hand
      When the user runs "shore provider auth test openrouter work"
      Then OpenRouter is asked about the key
      And the command says how the key stands, which Shore remembers

  Rule: The config is refused if it says two things about a provider's keys

    Scenario Outline: The keys in the config contradict each other
      Given the provider "openrouter" in the config has <keys>
      When Shore reads the config
      Then the config is refused with an error that names the provider

      Examples:
        | keys                                  |
        | two keys named "work"                 |
        | both api_key_env and a list of keys   |
        | a pin on a key that isn't in its list |
        | a pin on a key that is disabled       |
        | a list of keys and "no_auth = true"   |
