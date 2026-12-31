Feature: Thinking
  Many models can think before they answer. The reasoning effort says how much,
  in a word such as low or high; some models take a budget of tokens instead.
  Shore keeps the thinking with the reply it led to, so that it can be sent back
  to the model with later messages.

  Background:
    Given the character "ada"

  Rule: A model is offered the efforts that it can take

    Scenario Outline: The provider's list doesn't say which efforts a model has
      Given a model of a provider with the SDK <sdk>, whose efforts the list doesn't give
      When the user chooses an effort for the model
      Then the efforts to choose from are <efforts>

      Examples:
        | sdk          | efforts                                         |
        | anthropic    | adaptive, low, medium, high, xhigh, max and off |
        | claude_agent | low, medium, high, xhigh and max                |
        | agy          | low, medium, high and xhigh                     |
        | openai       | minimal, low, medium, high, xhigh, max and off  |
        | openrouter   | minimal, low, medium, high, xhigh, max and off  |
        | zai          | minimal, low, medium, high, xhigh, max and off  |
        | gemini       | minimal, low, medium, high and xhigh            |
        | deepseek     | low, high, max and off                          |
        | moonshot     | low, high, max and off                          |

    Scenario Outline: The provider's list says which efforts a model has
      Given the list of the provider "<provider>" gives a model the efforts low and high
      When the user chooses an effort for the model
      Then the efforts to choose from are <efforts>, and any other is refused

      Examples:
        | provider   | efforts           |
        | openrouter | low, high and off |
        | gemini     | low and high      |

    Scenario: A Claude model can't do without thinking
      Given Anthropic's list says that "claude-opus-5-6" always thinks
      When the user chooses an effort for "anthropic:claude-opus-5-6"
      Then off is not among the efforts to choose from, and is refused

    Scenario: A Gemini model refuses an effort
      Given ada's model is a model of the provider "gemini", with the effort xhigh
      When Google answers that the model doesn't support this level
      Then the reply fails with what Google said
      And xhigh is no longer among the efforts to choose from for that model
      And the next reply uses the effort in the config instead, or else the model's default

  Rule: The effort or the budget reaches each provider in its own terms

    Scenario Outline: The user turns thinking off
      Given ada's model is a model of the provider "<provider>", with the effort off
      When the user sends a message
      Then the request <request>

      Examples:
        | provider   | request               |
        | openai     | asks for no reasoning |
        | openrouter | asks for no reasoning |
        | nanogpt    | asks for no reasoning |
        | deepseek   | turns thinking off    |
        | moonshotai | turns thinking off    |
        | zai-api    | turns thinking off    |

    Scenario Outline: The user turns thinking off for a Claude model
      Given ada's model is "anthropic:<model>", with the effort off and "reasoning_budget_tokens = 4096"
      When the user sends a message
      Then the request <request>, and the budget isn't sent

      Examples:
        | model             | request                                                       |
        | claude-haiku-5-5  | turns thinking off                                            |
        | claude-sonnet-5-5 | turns off all thinking but its short notes between tool calls |

    Scenario Outline: A budget counts more than an effort
      Given ada's model is a model of the provider "<provider>"
      And it has the effort high and "reasoning_budget_tokens = 4096"
      When the user sends a message
      Then the model may think for up to 4,096 tokens, and the effort isn't sent

      Examples:
        | provider  |
        | anthropic |
        | gemini    |

    Scenario Outline: A budget for Claude is kept within what Anthropic allows
      Given a reply of ada's Claude model at Anthropic can have up to 32,768 tokens
      And its reasoning_budget_tokens is <budget>
      When the user sends a message
      Then the model may think for up to <sent> tokens

      Examples:
        | budget | sent   |
        | 100    | 1,024  |
        | 4096   | 4,096  |
        | 100000 | 32,767 |

    Scenario: A Claude model at Anthropic gets an effort
      Given ada's model is "anthropic:claude-opus-5-6", with the effort high
      When the user sends a message
      Then the request leaves it to the model when to think, and asks for the effort high

    Scenario Outline: An effort means something else to an older Gemini model
      Given ada's model is "gemini:<model>", with the effort high
      When the user sends a message
      Then the request <request>

      Examples:
        | model          | request                                   |
        | gemini-3-pro   | asks for the thinking level high          |
        | gemini-2.5-pro | leaves it to the model how much it thinks |

    Scenario Outline: Nothing is set for a Gemini model
      Given ada's model is "gemini:<model>", with no effort and no budget
      When the user sends a message
      Then the request <request>

      Examples:
        | model          | request                                               |
        | gemini-3-pro   | asks to see the thinking, which the model does anyway |
        | gemini-2.5-pro | says nothing about thinking                           |

  Rule: A model gets back only thinking that it can read

    Scenario: The model that did the thinking goes on answering
      Given ada's last reply in "Garden" has thinking by the model that answers there
      When the user sends the next message
      Then the model is sent that thinking with the reply

    Scenario Outline: Another Claude model goes on answering
      Given ada's last reply in "Garden" has thinking by "anthropic:<writer>"
      When the user gives the thread the model "anthropic:<reader>" and sends a message
      Then the model is sent that reply <how>

      Examples:
        | writer            | reader            | how                  |
        | claude-opus-5-5   | claude-opus-5-6   | with its thinking    |
        | claude-sonnet-5-6 | claude-opus-5-6   | with its thinking    |
        | claude-haiku-5-5  | claude-sonnet-5-6 | with its thinking    |
        | claude-opus-5-6   | claude-opus-5-5   | without its thinking |
        | claude-opus-5-6   | claude-sonnet-5-6 | without its thinking |
        | claude-opus-5-5   | claude-sonnet-5-5 | without its thinking |

    Scenario: A model of another provider goes on answering
      Given ada's last reply in "Garden" has thinking by "anthropic:claude-opus-5-6"
      When the user gives the thread a model of the provider "openrouter" and sends a message
      Then the model is sent that reply without its thinking
      And it is logged that the thinking was left out

    Scenario Outline: The user has earlier thinking left out
      Given chat.reasoning_replay is none in the config
      And ada's last reply <reply>
      When the user sends the next message
      Then the model is sent that reply <how>

      Examples:
        | reply           | how                  |
        | has only words  | without its thinking |
        | has a tool call | with its thinking    |

  Rule: A conversation goes on when Anthropic no longer accepts its thinking

    Scenario: Something said before the thinking has changed
      Given a message before a reply with thinking has changed in "Garden"
      When Anthropic refuses the next request because that thinking no longer fits
      Then Shore sends the request again and has Anthropic drop that thinking
      And the user gets the reply

    Scenario: Thinking is turned off when that happens
      Given a message before a reply with thinking has changed in "Garden"
      And ada's model has the effort off
      When Anthropic refuses the next request because that thinking no longer fits
      Then Shore sends the request again without any earlier thinking
      And the user gets the reply

    Scenario: The next message in that conversation
      Given Shore has had Anthropic drop thinking in "Garden" since the daemon started
      When the user sends another message in "Garden" to the same model
      Then the request has Anthropic drop such thinking from the start, and isn't refused for it
