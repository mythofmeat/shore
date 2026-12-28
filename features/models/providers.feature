Feature: Providers
  A provider is a service that runs models, such as OpenRouter, or a server of
  the user's own. Each is a table `[providers.<name>]` in the config, which the
  user changes by hand, with `shore provider` or in the web client. Its SDK is
  the way Shore talks to it: a server that works like OpenAI's has the SDK openai.

  Rule: A provider Shore knows needs only its name

    Scenario Outline: Shore knows the SDK and the address of a known provider
      When the user runs "shore provider add <name> --no-key"
      Then the provider has the SDK "<sdk>" and its requests go to <address>

      Examples:
        | name        | sdk        | address                              |
        | anthropic   | anthropic  | https://api.anthropic.com            |
        | openai      | openai     | https://api.openai.com/v1            |
        | openrouter  | openrouter | https://openrouter.ai/api/v1         |
        | gemini      | gemini     | Google's Gemini API                  |
        | deepseek    | deepseek   | https://api.deepseek.com/v1          |
        | moonshotai  | moonshot   | https://api.moonshot.ai/v1           |
        | xai         | openai     | https://api.x.ai/v1                  |
        | zhipuai     | openai     | https://open.bigmodel.cn/api/paas/v4 |
        | zai-api     | zai        | https://api.z.ai/api/paas/v4         |
        | zai-sub     | zai        | https://api.z.ai/api/coding/paas/v4  |
        | nanogpt     | nanogpt    | https://nano-gpt.com/api/v1          |
        | opencode-go | openai     | https://opencode.ai/zen/go/v1        |

    Scenario: Adding a known provider writes only what Shore doesn't know
      When the user runs "shore provider add openrouter --no-key"
      Then the config has:
        """
        [providers.openrouter]
        discover = true
        """

    Scenario: The command goes on to ask for a key
      Given the daemon's environment has no OPENROUTER_API_KEY
      When the user runs "shore provider add openrouter" in a terminal
      Then the command asks for the key, which isn't shown as it is typed

    Scenario: The daemon's environment already has the key
      Given the daemon's environment has OPENROUTER_API_KEY
      When the user runs "shore provider add openrouter" in a terminal
      Then the command says that Shore uses that key and doesn't ask for one

    Scenario: The providers Shore knows are listed
      Given the user has the provider "openrouter"
      When the user runs "shore provider add"
      Then the command lists the providers that need only a name, each with its SDK
      And it says which environment variable each one's key is read from, or how it signs in instead
      And "openrouter" is marked as added

  Rule: Any other provider needs its SDK, and an address if that is openai or nanogpt

    Scenario: A server of the user's own is added
      When the user runs "shore provider add local --sdk openai --base-url http://localhost:11434/v1 --no-auth"
      Then the config has:
        """
        [providers.local]
        sdk = "openai"
        base_url = "http://localhost:11434/v1"
        discover = true
        no_auth = true
        """

    Scenario Outline: A provider that can't be added as asked is refused
      Given the user has the provider "opencode-go"
      When the user runs "shore provider add <arguments>"
      Then the command fails and says that <reason>
      And nothing changes

      Examples:
        | arguments                                     | reason                                             |
        | local                                         | Shore doesn't know the provider and needs its SDK  |
        | local --sdk openai                            | a provider with this SDK needs a base URL          |
        | local --sdk openai --base-url ftp://localhost | a base URL starts with http:// or https://         |
        | local --sdk llama                             | Shore has no such SDK, and names the ones it has   |
        | Local --sdk anthropic                         | a name has only lowercase letters, digits, - and _ |
        | opencode_go --sdk anthropic                   | "opencode-go" is configured already                |

  Rule: A change to a provider goes to the config file that defines it

    Scenario: Several settings of a provider are changed at once
      Given the user has the provider "openrouter"
      When the user runs "shore provider set openrouter --no-discover --default max-output-tokens=8000"
      Then the command says what it changed
      And the config has:
        """
        [providers.openrouter]
        discover = false
        max_output_tokens = 8000
        """

    Scenario: A provider is defined in a file of its own
      Given "conf.d/local.toml" in the config folder defines the provider "local"
      When the user runs "shore provider set local --no-discover"
      Then the change is written to "conf.d/local.toml"

    Scenario: A provider's address goes back to its default
      Given the provider "openai" has the base URL "http://localhost:8080/v1"
      When the user runs "shore provider set openai --reset base-url"
      Then its requests go to https://api.openai.com/v1 again

  Rule: A provider is found by its name, whatever its case and dashes

    Scenario: A provider is named a little differently
      Given the user has the provider "zai-sub"
      When the user runs "shore provider show ZAI_sub"
      Then the command shows the provider "zai-sub"

    Scenario: A provider the user doesn't have is asked for
      Given the user has the providers "gemini" and "openrouter"
      When the user runs "shore provider show deepseek"
      Then the command fails and names the two providers the user has
      And it says how to add "deepseek"

  Rule: A provider that is turned off keeps its settings but isn't used

    Scenario: A provider is turned off
      Given Shore has found models at the provider "openrouter"
      When the user runs "shore provider set openrouter --disable"
      Then the models of that provider are no longer offered, even those with a table in the config
      And choosing one of them by name is refused because Shore doesn't find it
      And the provider and its keys are still in the config

  Rule: A provider that needs no key is sent none

    Scenario: The user's own server needs no key
      Given the provider "local" has the SDK openai and "no_auth = true"
      When a message goes to one of its models
      Then the request has no Authorization header

    Scenario: A provider with keys can't be told to do without
      Given the provider "openrouter" has a key "work"
      When the user runs "shore provider set openrouter --no-auth"
      Then the command fails and says that its keys have to be removed first

  Rule: A provider can't be removed while something uses it

    Scenario Outline: What keeps a provider from being removed
      Given <what> is a model of the provider "openrouter"
      When the user runs "shore provider remove openrouter --yes"
      Then the command fails and says that <what> uses the provider
      And nothing changes

      Examples:
        | what                                      |
        | chat.model in the config                  |
        | chat.model in ada's own config            |
        | the model chosen for ada                  |
        | the model of a thread that isn't archived |

    Scenario: The model of a project doesn't keep its provider
      Given the model of ada's project "House" is of the provider "openrouter", which nothing else uses
      When the user runs "shore provider remove openrouter --yes"
      Then the provider is removed
      And ada answers in the threads of "House" with its own model

    Scenario: What goes with a provider that is removed
      Given nothing but an archived thread uses the provider "openrouter"
      And the provider has the stored keys "work" and "personal", and a spend limit on "work"
      When the user runs "shore provider remove openrouter --yes"
      Then the provider is taken out of every config file that defines it
      And its keys are deleted, and the command says that two keys and one limit went with it
      And the rest of the config is as it was

    Scenario Outline: Removing a provider has to be confirmed
      Given nothing uses the provider "openrouter"
      When the user runs "shore provider remove openrouter" <how>
      Then <outcome>

      Examples:
        | how                                  | outcome                                          |
        | in a terminal and answers "yes"      | the provider is removed                          |
        | in a terminal and just presses Enter | nothing changes                                  |
        | without a terminal                   | the command fails and says to confirm with --yes |
