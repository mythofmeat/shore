Feature: Model settings
  Settings such as temperature and max_output_tokens say how a model is used.
  The config can have them for a provider and for one of its models. Shore also
  saves them itself, for one character or for all, with `shore model setting` or
  in the web client.

  Background:
    Given the character "ada"

  Rule: The setting that is closest to the character counts

    Scenario Outline: A setting has a value in several places
      Given max_output_tokens in the config is <provider> for "openrouter" and <model> for its model "acme/large"
      And it is saved for that model as <everyone> for all characters and as <own> for ada
      When ada uses "openrouter:acme/large"
      Then a reply can have up to <limit> tokens

      Examples:
        | provider | model   | everyone | own     | limit |
        | not set  | not set | not set  | not set | 32768 |
        | 1000     | not set | not set  | not set | 1000  |
        | 1000     | 2000    | not set  | not set | 2000  |
        | 1000     | 2000    | 3000     | not set | 3000  |
        | 1000     | 2000    | 3000     | 4000    | 4000  |

    Scenario: A setting is saved for one character and one model
      Given ada and another character, "bea", both use "openrouter:acme/large"
      When the user runs "shore -c ada model setting temperature 0.8"
      Then ada uses "openrouter:acme/large" with the temperature 0.8
      And nothing changes for bea, or for ada with another model

    Scenario: A setting is saved for all characters
      Given ada and another character, "bea", both use "openrouter:acme/large"
      When the user runs "shore -c ada model setting temperature 0.8 --global"
      Then both use "openrouter:acme/large" with the temperature 0.8

    Scenario: A setting is saved for a model that isn't in use
      Given ada uses "openrouter:acme/large"
      When the user runs "shore model setting temperature 0.8 --model openrouter:acme/small"
      Then the temperature is saved for "openrouter:acme/small"
      And ada goes on using "openrouter:acme/large"

    Scenario: A saved setting is taken back
      Given the temperature 0.8 is saved for ada's model, and the config has 0.5
      When the user runs "shore model setting temperature --reset"
      Then ada uses the model with the temperature 0.5

  Rule: Shore shows what is set and where it comes from

    Scenario: The user looks at the settings of the model in use
      Given ada's model has a temperature saved for ada and a max_output_tokens saved for all characters
      When the user runs "shore model setting"
      Then the command names the model and where that choice comes from
      And it lists both settings, each with whether it is ada's own or for all characters

  Rule: A model is not given a setting that it doesn't take

    Scenario Outline: A setting that doesn't fit the model is refused
      Given ada's model is at a provider with the SDK <sdk>
      When the user runs "shore model setting <setting>"
      Then the command fails and says that the setting doesn't apply to the model

      Examples:
        | sdk          | setting                      |
        | anthropic    | temperature 0.5              |
        | anthropic    | top_p 0.9                    |
        | claude_agent | temperature 0.5              |
        | claude_agent | top_p 0.9                    |
        | agy          | temperature 0.5              |
        | openrouter   | reasoning_budget_tokens 2048 |
        | gemini       | cache_ttl 1h                 |
        | openrouter   | gemini_thinking_mode level   |
        | openai       | zai_clear_reasoning true     |

    Scenario: The provider's list says that a model doesn't take a setting
      Given OpenRouter's list says that "acme/large" takes top_p and not temperature
      When the user runs "shore model setting temperature 0.8 --model openrouter:acme/large"
      Then the command fails and says that the setting doesn't apply to the model

    Scenario: The config has a setting that the model refuses
      Given the config has "temperature = 0.5" for the provider "anthropic"
      When a message goes to one of its models
      Then the request has no temperature
      And it is logged that Shore left the temperature out

    Scenario: A setting was saved before Shore knew that the model refuses it
      Given the temperature 0.8 is saved for "openrouter:acme/large"
      And OpenRouter's list has come to say that "acme/large" doesn't take a temperature
      When a message goes to that model
      Then the request has no temperature
      And it is logged that Shore left the temperature out

  Rule: openrouter_routing says which providers OpenRouter may pass a request to

    Scenario: The config has preferences for OpenRouter
      Given the config has:
        """
        [chat."openrouter:acme/large".openrouter_routing]
        order = ["bluebell", "foxglove"]
        allow_fallbacks = false
        """
      When a message goes to "openrouter:acme/large"
      Then OpenRouter is sent those preferences with the request

  Rule: A setting takes only values that mean something for it

    Scenario Outline: A value can be written in more than one way
      Given ada's model takes the setting <setting>
      When the user sets <setting> to "<value>"
      Then it is saved as <saved>

      Examples:
        | setting          | value    | saved |
        | supports_images  | yes      | true  |
        | supports_images  | off      | false |
        | reasoning_replay | off      | none  |
        | reasoning_effort | disabled | off   |
        | cache_ttl        | 60m      | 1h    |

    Scenario Outline: A value that means nothing for the setting is refused
      Given ada's model takes the setting <setting>
      When the user sets <setting> to "<value>"
      Then Shore refuses because the setting has to be <kind>

      Examples:
        | setting              | value | kind                  |
        | temperature          | warm  | a number              |
        | max_output_tokens    | 8.5   | a whole number        |
        | max_tool_rounds      | 0     | at least 1            |
        | cache_ttl            | soon  | a length of time      |
        | supports_images      | maybe | true or false         |
        | reasoning_replay     | some  | all or none           |
        | gemini_thinking_mode | high  | auto, budget or level |

    Scenario: A setting that Shore doesn't have is refused
      When the user runs "shore model setting creativity high"
      Then the command fails and names the settings there are

  Rule: max_tool_rounds limits how often a reply can go back to using tools

    Scenario: A reply reaches the limit
      Given max_tool_rounds is 8 for ada's model
      When ada has used tools in eight rounds of one reply
      Then ada finishes the reply with what it has, and no more tools are run for it

    Scenario: The last answer asks for a tool again
      Given max_tool_rounds is 8 for ada's model, and ada has used tools in eight rounds of one reply
      When ada asks for another tool in the answer that ends the reply
      Then the tool isn't run
      And the thread shows it as a call that was cut off
      And the model isn't sent it with later messages
