Feature: The models on offer
  The user chooses from the models that have a table in the config and those that
  Shore finds by asking the providers for their lists. A model is named by its
  provider and its ID, as in `openrouter:acme/large`.

  Background:
    Given the character "ada"

  Rule: The list has the models in the config and those the providers have

    Scenario: Where the models on offer come from
      Given the config has:
        """
        [chat."openai:acme-small"]
        max_output_tokens = 4096

        [providers.openrouter]
        discover = true
        """
      And Shore has found "acme/large" and "acme/tiny" at OpenRouter
      When the user runs "shore model"
      Then the list has "acme-small" of openai, and "acme/large" and "acme/tiny" of openrouter

    Scenario: A model is in the config and on the provider's list
      Given OpenRouter's list says that "acme/large" takes 1,000,000 tokens of context, and at most 64,000 in a reply
      And the config has:
        """
        [chat."openrouter:acme/large"]
        max_tool_rounds = 8
        """
      When ada uses "openrouter:acme/large"
      Then a reply can go back to using tools 8 times, and the rest is as the list says

    Scenario: A model that isn't on the list is asked for
      Given Shore hasn't found "acme/new" at the provider "openrouter"
      When the user runs "shore model use openrouter:acme/new"
      Then ada uses "openrouter:acme/new"

    Scenario Outline: A model is asked for by its ID alone
      Given Shore has found "acme/large" at <providers>
      When the user runs "shore model use acme/large"
      Then <outcome>

      Examples:
        | providers              | outcome                                               |
        | openrouter only        | ada uses "openrouter:acme/large"                      |
        | openrouter and nanogpt | the command fails and names the model at both         |
        | no provider            | the command fails and says that the model isn't found |

  Rule: Shore fetches the lists of the providers that have discover on

    Scenario: The lists are fetched when the daemon starts
      Given the provider "openrouter" has "discover = true" and Shore has no list of it
      When the daemon starts
      Then Shore asks OpenRouter for its models

    Scenario: A list is a day old
      Given Shore has fetched the list of "openrouter" a day ago, and that of "nanogpt" this morning
      When Shore looks at the lists, as it does when the daemon starts and every hour after that
      Then it fetches the list of "openrouter" again, and leaves the other

    Scenario: A list becomes a day old while Shore is paused
      Given Shore is paused
      When the lists are due to be looked at
      Then no provider is asked for its models

    Scenario: A provider can't be asked for its models
      Given Shore has found models at the provider "openrouter"
      When Shore can't fetch its list again a day later
      Then the models found before are still on offer
      And the failure is logged, and Shore tries again after another day

    Scenario: The user has the lists fetched
      Given the user has the providers "openrouter", "local" and "xai"
      And "local" can't be reached and "xai" is disabled
      When the user runs "shore provider refresh"
      Then the command says how many models "openrouter" has, and why "local" has no new list
      And it says that "xai" was skipped because it is disabled

  Rule: The user decides which of a provider's models are offered

    Scenario Outline: Patterns in ignore_models hide models
      Given ignore_models of the provider "openrouter" is <patterns>
      When Shore finds "<model>" there
      Then the model is <shown>

      Examples: A star stands for any text, ! brings models back and the last pattern that fits counts
        | patterns         | model          | shown   |
        | ["*:free"]       | acme/tiny:free | hidden  |
        | ["*:free"]       | acme/large     | offered |
        | ["*", "!acme/*"] | acme/large     | offered |
        | ["*", "!acme/*"] | other/large    | hidden  |
        | ["!acme/*", "*"] | acme/large     | hidden  |

    Scenario Outline: A hidden model is asked for by name
      Given ignore_models of the provider "openrouter" hides "acme/tiny:free"
      When the user runs "<command> openrouter:acme/tiny:free"
      Then the command fails and says that ignore_models of "openrouter" hides the model

      Examples:
        | command                         |
        | shore model use                 |
        | shore -t roof model use         |
        | shore thread new beds --model   |
        | shore project set house --model |

    Scenario: The model a character uses gets hidden
      Given ada's model is "openrouter:acme/large"
      When the user runs "shore provider set openrouter --ignore-models 'acme/*'"
      Then ada goes on using "openrouter:acme/large"

    Scenario: The user looks at the hidden models
      Given ignore_models of the provider "openrouter" hides "acme/tiny:free"
      When the user runs "shore model"
      Then the command says that one model is hidden
      And "shore model --all" lists it with the others

    Scenario: A model is made a favorite
      Given ignore_models of the provider "openrouter" hides "acme/tiny:free"
      When the user runs "shore model fav openrouter:acme/tiny:free"
      Then that model comes first in the list of every character, although it is hidden

  Rule: Shore knows how many tokens of context a model takes

    Scenario Outline: The user's config comes before the provider's list
      Given the provider "openrouter" has <config> in the config
      And OpenRouter's list says <listed> of the context of "acme/large"
      When ada uses "openrouter:acme/large"
      Then Shore takes the model's context to be <size> tokens

      Examples:
        | config                      | listed         | size    |
        | max_context_tokens = 100000 | 128,000 tokens | 100,000 |
        | no max_context_tokens       | 128,000 tokens | 128,000 |
        | no max_context_tokens       | nothing        | 200,000 |

    Scenario Outline: A Claude model's context is known from its name
      Given neither the config nor the provider's list says how much context "<model>" takes
      When ada uses "anthropic:<model>"
      Then Shore takes the model's context to be <size> tokens

      Examples:
        | model             | size      |
        | claude-opus-4-5   | 200,000   |
        | claude-opus-4-6   | 1,000,000 |
        | claude-sonnet-4-5 | 200,000   |
        | claude-sonnet-4-6 | 1,000,000 |
        | claude-haiku-4-5  | 200,000   |
        | claude-haiku-5-5  | 1,000,000 |
        | claude-opus-5-6   | 1,000,000 |

    Scenario: The user looks a model up
      Given the config has the model "opus"
      When the user runs "shore model info opus"
      Then the command gives the model's provider, its ID there, its SDK and the variable its key is read from
      And it gives the most tokens of context and of output that it takes, where Shore knows them

    Scenario: The provider reports another size during a reply
      Given Shore only knows the context of ada's model from its name
      When Claude Code reports the size of the model's context during a reply
      Then Shore uses that size from the next reply on

  Rule: Shore says which of NanoGPT's models the subscription covers

    Scenario: The models of NanoGPT are listed
      Given NanoGPT has "acme/large" on the list of its subscription and "acme/pro" on its paid list
      When the user runs "shore provider models nanogpt"
      Then "acme/large" is marked as included, and "acme/pro" as paid
