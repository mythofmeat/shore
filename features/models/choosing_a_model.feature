Feature: Choosing a model
  A character has a model that answers in its threads. A project or a single
  thread can be given another one. With a model goes a reasoning effort: how much
  the model thinks before it answers.

  Background:
    Given the character "ada"

  Rule: A character uses the model chosen for it, or else the one in the config

    Scenario Outline: The model a character uses
      Given <choice> for ada
      And the config <config>
      When the user sends a message in a thread that has no model of its own
      Then the message is answered by "<model>"

      Examples:
        | choice                                 | config                                         | model                 |
        | the user chose "openrouter:acme/large" | has "openrouter:acme/small" as chat.model      | openrouter:acme/large |
        | the user chose no model                | has "openrouter:acme/small" as chat.model      | openrouter:acme/small |
        | the user chose no model                | has no chat.model, only a table for "xai:acme" | xai:acme              |

    Scenario: There is no model at all
      Given no model is chosen for ada, and the config has no chat.model and no table for a model
      When the user sends a message
      Then Shore refuses because it has no model, and says how to set one in the config

    Scenario: The user chooses a character's model
      Given ada and another character, "bea", both use chat.model of the config
      When the user runs "shore -c ada model use openrouter:acme/large"
      Then ada uses "openrouter:acme/large" in every thread that has no model of its own
      And bea still uses chat.model

    Scenario: The user takes the choice back
      Given the user has chosen "openrouter:acme/large" for ada
      When the user runs "shore model reset"
      Then ada uses chat.model of the config again, and the command names that model

    Scenario Outline: The user names a model that Shore can't find
      Given no provider has a model "acme/larg"
      When the user runs "<command> acme/larg"
      Then the command fails and says that the model was not found
      And nothing is changed, and no thread or project is made

      Examples:
        | command                        |
        | shore model use                |
        | shore -t roof model use        |
        | shore thread new beds --model  |
        | shore project new Beds --model |

  Rule: A choice for one thread holds in that thread only

    Scenario: The user chooses a model for one thread
      When the user runs "shore -t roof model use openrouter:acme/small"
      Then the thread "roof" uses "openrouter:acme/small"
      And ada's other threads go on using the model they had

    Scenario: The character's model is changed from a thread with a model of its own
      Given the user has chosen the thread "roof" with "shore thread use"
      And the thread "roof" has a model of its own
      When the user runs "shore model use openrouter:acme/large"
      Then ada uses "openrouter:acme/large" in the threads that have no model of their own
      And the command says that "roof" keeps its own model

    Scenario: The user takes back the model of one thread
      Given the thread "roof" has a model and an effort of its own
      When the user runs "shore -t roof model reset"
      Then the thread "roof" uses the model of its project, or else ada's
      And it keeps its effort

  Rule: A model and its effort are chosen together

    Scenario: The user gives a model and an effort
      When the user runs "shore model use openrouter:acme/large --effort high"
      Then ada uses "openrouter:acme/large" with the effort high

    Scenario Outline: The model doesn't have the effort
      Given "openrouter:acme/large" has only the efforts low and high
      When the user runs "<command>"
      Then the command fails and says which efforts the model has
      And neither the model nor the effort changes

      Examples:
        | command                                                    |
        | shore model use openrouter:acme/large --effort max         |
        | shore -t roof model use openrouter:acme/large --effort max |

    Scenario: The character's effort is remembered for each model
      Given ada's effort for "openrouter:acme/large" is high
      And ada uses "openrouter:acme/small" with the effort low
      When the user runs "shore model use openrouter:acme/large"
      Then ada uses "openrouter:acme/large" with the effort high

    Scenario: The user changes only the effort of a thread
      When the user runs "shore -t roof model setting reasoning_effort low"
      Then the thread "roof" has the effort low, with the model it already had

    Scenario: A thread's effort doesn't fit its new model
      Given the thread "roof" has the effort max
      When the user gives the thread a model that has only the efforts low and high
      Then the thread uses the new model with the character's effort for it

  Rule: A chosen model whose provider is turned off gives way to the next choice

    Scenario Outline: The provider of the chosen model is turned off
      Given <choice> is a model of the provider "xai"
      And the provider "xai" is disabled
      When the user sends a message in the thread "Roof"
      Then the message is answered by <model>

      Examples:
        | choice                         | model                                                           |
        | the model of the thread "Roof" | the model of the character                                      |
        | the model chosen for ada       | chat.model of the config                                        |
        | chat.model of the config       | the first model with a table in the config whose provider is on |

  Rule: A shorthand of Claude Code stands for the model it means

    Scenario: The user chooses a model by its shorthand
      Given Claude Code says that "sonnet" means "claude-sonnet-5-6"
      When the user runs "shore model use claude_agent:sonnet"
      Then ada uses "claude_agent:sonnet", with the efforts of "claude-sonnet-5-6"
